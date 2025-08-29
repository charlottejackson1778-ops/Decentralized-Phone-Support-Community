;; BountyEscrow Smart Contract
;; This contract manages escrows for bounties in the FixPhone Forum. It secures FIX tokens until a solution is accepted or a timeout occurs.
;; Features: Escrow deposit/release/refund, timeouts, platform fees, multi-party approval (optional), integration with token and reputation contracts,
;; pausability, event logging, and security checks. This makes it robust for handling rewards transparently and securely.

;; Assumptions: Calls to external contracts like .fix-token, .user-registry, .complaint-registry, .solution-submission.

;; Constants
(define-constant ERR-UNAUTHORIZED u100)
(define-constant ERR-PAUSED u101)
(define-constant ERR-INVALID-AMOUNT u102)
(define-constant ERR-INVALID-COMPLAINT u103)
(define-constant ERR-ALREADY-ESCROWED u104)
(define-constant ERR-NOT-ESCROWED u105)
(define-constant ERR-TIMEOUT-NOT-REACHED u106)
(define-constant ERR-TIMEOUT-REACHED u107)
(define-constant ERR-INVALID-FEE u108)
(define-constant ERR-INVALID-APPROVER u109)
(define-constant ERR-APPROVAL-REQUIRED u110)
(define-constant ERR-INVALID-STATE u111)
(define-constant CONTRACT-OWNER tx-sender)
(define-constant DEFAULT-TIMEOUT u1440) ;; ~10 days (144 blocks/day * 10)
(define-constant MAX-FEE-PERCENT u10) ;; 10% max platform fee
(define-constant FEE-RECIPIENT tx-sender) ;; Platform fee recipient

;; Data Variables
(define-data-var admin principal CONTRACT-OWNER)
(define-data-var paused bool false)
(define-data-var platform-fee-percent uint u5) ;; 5% default fee

;; Maps
(define-map escrows uint { 
  complaint-id: uint, 
  amount: uint, 
  depositor: principal, 
  timeout-block: uint, 
  state: (string-ascii 20), ;; "active", "released", "refunded", "disputed"
  approvers: (list 5 principal), ;; Optional multi-approvers
  approvals: uint, ;; Count of approvals
  required-approvals: uint 
})
(define-map disputes uint { resolver: principal, reason: (string-utf8 500), resolved: bool })

;; Private Functions
(define-private (is-admin (caller principal))
  (is-eq caller (var-get admin))
)

(define-private (is-paused)
  (var-get paused)
)

(define-private (check-pause)
  (if (is-paused) (err ERR-PAUSED) (ok true))
)

(define-private (calculate-fee (amount uint))
  (/ (* amount (var-get platform-fee-percent)) u100)
)

(define-private (transfer-token (amount uint) (sender principal) (recipient principal))
  (contract-call? .fix-token transfer amount sender recipient none)
)

(define-private (update-reputation (user principal) (change int))
  (contract-call? .user-registry update-reputation user change "bounty-event")
)

;; Public Functions

;; Deposit Bounty into Escrow
(define-public (escrow-bounty (complaint-id uint) (amount uint) (timeout (optional uint)) (approvers (optional (list 5 principal))) (required-approvals uint))
  (let ((complaint (contract-call? .complaint-registry get-complaint complaint-id))
        (actual-timeout (default-to (+ block-height DEFAULT-TIMEOUT) timeout)))
    (try! (check-pause))
    (asserts! (is-some complaint) (err ERR-INVALID-COMPLAINT))
    (asserts! (> amount u0) (err ERR-INVALID-AMOUNT))
    (asserts! (is-none (map-get? escrows complaint-id)) (err ERR-ALREADY-ESCROWED))
    (asserts! (<= required-approvals (match approvers aps (len aps) u1)) (err ERR-INVALID-APPROVER))
    (try! (transfer-token amount tx-sender (as-contract tx-sender)))
    (map-set escrows complaint-id { 
      complaint-id: complaint-id, 
      amount: amount, 
      depositor: tx-sender, 
      timeout-block: actual-timeout, 
      state: "active", 
      approvers: (default-to (list ) approvers), 
      approvals: u0, 
      required-approvals: required-approvals 
    })
    (print { event: "escrow-deposited", complaint-id: complaint-id, amount: amount, depositor: tx-sender })
    (ok true)
  )
)

;; Release Bounty to Solver
(define-public (release-bounty (complaint-id uint) (recipient principal))
  (let ((escrow (unwrap! (map-get? escrows complaint-id) (err ERR-NOT-ESCROWED)))
        (complaint (unwrap! (contract-call? .complaint-registry get-complaint complaint-id) (err ERR-INVALID-COMPLAINT)))
        (fee (calculate-fee (get amount escrow)))
        (net-amount (- (get amount escrow) fee)))
    (try! (check-pause))
    (asserts! (is-eq (get state escrow) "active") (err ERR-INVALID-STATE))
    (asserts! (is-eq tx-sender (get poster complaint)) (err ERR-UNAUTHORIZED))
    (asserts! (>= (get approvals escrow) (get required-approvals escrow)) (err ERR-APPROVAL-REQUIRED))
    (try! (as-contract (transfer-token net-amount tx-sender recipient)))
    (try! (as-contract (transfer-token fee tx-sender FEE-RECIPIENT)))
    (map-set escrows complaint-id (merge escrow { state: "released" }))
    (try! (update-reputation recipient 10))
    (print { event: "bounty-released", complaint-id: complaint-id, recipient: recipient, amount: net-amount, fee: fee })
    (ok true)
  )
)

;; Refund Bounty after Timeout
(define-public (refund-bounty (complaint-id uint))
  (let ((escrow (unwrap! (map-get? escrows complaint-id) (err ERR-NOT-ESCROWED))))
    (try! (check-pause))
    (asserts! (is-eq (get state escrow) "active") (err ERR-INVALID-STATE))
    (asserts! (is-eq tx-sender (get depositor escrow)) (err ERR-UNAUTHORIZED))
    (asserts! (> block-height (get timeout-block escrow)) (err ERR-TIMEOUT-NOT-REACHED))
    (try! (as-contract (transfer-token (get amount escrow) tx-sender (get depositor escrow))))
    (map-set escrows complaint-id (merge escrow { state: "refunded" }))
    (print { event: "bounty-refunded", complaint-id: complaint-id, depositor: (get depositor escrow) })
    (ok true)
  )
)

;; Approve Release (for multi-approver escrows)
(define-public (approve-release (complaint-id uint))
  (let ((escrow (unwrap! (map-get? escrows complaint-id) (err ERR-NOT-ESCROWED))))
    (try! (check-pause))
    (asserts! (is-eq (get state escrow) "active") (err ERR-INVALID-STATE))
    (asserts! (is-some (index-of? (get approvers escrow) tx-sender)) (err ERR-INVALID-APPROVER))
    (map-set escrows complaint-id (merge escrow { approvals: (+ (get approvals escrow) u1) }))
    (print { event: "release-approved", complaint-id: complaint-id, approver: tx-sender })
    (ok true)
  )
)

;; Initiate Dispute
(define-public (initiate-dispute (complaint-id uint) (reason (string-utf8 500)))
  (let ((escrow (unwrap! (map-get? escrows complaint-id) (err ERR-NOT-ESCROWED))))
    (try! (check-pause))
    (asserts! (is-eq (get state escrow) "active") (err ERR-INVALID-STATE))
    (asserts! (or (is-eq tx-sender (get depositor escrow)) (contract-call? .solution-submission is-solver complaint-id tx-sender)) (err ERR-UNAUTHORIZED))
    (map-set disputes complaint-id { resolver: tx-sender, reason: reason, resolved: false })
    (map-set escrows complaint-id (merge escrow { state: "disputed" }))
    (print { event: "dispute-initiated", complaint-id: complaint-id, initiator: tx-sender, reason: reason })
    (ok true)
  )
)

;; Resolve Dispute (Admin only)
(define-public (resolve-dispute (complaint-id uint) (release-to principal) (refund-percent uint))
  (let ((escrow (unwrap! (map-get? escrows complaint-id) (err ERR-NOT-ESCROWED)))
        (dispute (unwrap! (map-get? disputes complaint-id) (err ERR-INVALID-STATE)))
        (amount (get amount escrow))
        (refund-amount (/ (* amount refund-percent) u100))
        (release-amount (- amount refund-amount)))
    (asserts! (is-admin tx-sender) (err ERR-UNAUTHORIZED))
    (asserts! (is-eq (get state escrow) "disputed") (err ERR-INVALID-STATE))
    (asserts! (<= refund-percent u100) (err ERR-INVALID-FEE))
    (try! (as-contract (transfer-token release-amount tx-sender release-to)))
    (try! (as-contract (transfer-token refund-amount tx-sender (get depositor escrow))))
    (map-set escrows complaint-id (merge escrow { state: "released" }))
    (map-set disputes complaint-id (merge dispute { resolved: true }))
    (print { event: "dispute-resolved", complaint-id: complaint-id, release-to: release-to, refund-percent: refund-percent })
    (ok true)
  )
)

;; Admin: Set Platform Fee
(define-public (set-platform-fee (new-fee uint))
  (begin
    (asserts! (is-admin tx-sender) (err ERR-UNAUTHORIZED))
    (asserts! (<= new-fee MAX-FEE-PERCENT) (err ERR-INVALID-FEE))
    (var-set platform-fee-percent new-fee)
    (print { event: "platform-fee-set", new-fee: new-fee })
    (ok true)
  )
)

;; Admin: Pause
(define-public (pause)
  (begin
    (asserts! (is-admin tx-sender) (err ERR-UNAUTHORIZED))
    (var-set paused true)
    (print { event: "pause" })
    (ok true)
  )
)

;; Admin: Unpause
(define-public (unpause)
  (begin
    (asserts! (is-admin tx-sender) (err ERR-UNAUTHORIZED))
    (var-set paused false)
    (print { event: "unpause" })
    (ok true)
  )
)

;; Admin: Transfer Admin
(define-public (transfer-admin (new-admin principal))
  (begin
    (asserts! (is-admin tx-sender) (err ERR-UNAUTHORIZED))
    (var-set admin new-admin)
    (print { event: "transfer-admin", new-admin: new-admin })
    (ok true)
  )
)

;; Read-Only Functions
(define-read-only (get-escrow (complaint-id uint))
  (map-get? escrows complaint-id)
)

(define-read-only (get-dispute (complaint-id uint))
  (map-get? disputes complaint-id)
)

(define-read-only (get-platform-fee)
  (var-get platform-fee-percent)
)

(define-read-only (get-paused)
  (is-paused)
)

(define-read-only (get-admin)
  (var-get admin)
)

;; Initialization
;; No initial data needed