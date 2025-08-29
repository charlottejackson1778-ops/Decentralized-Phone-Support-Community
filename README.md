# FixPhone Forum: Decentralized Phone Support Community

## Overview

FixPhone Forum is a Web3 project built on the Stacks blockchain using Clarity smart contracts. It creates a decentralized community forum where users can post complaints or issues related to mobile phones (e.g., hardware failures, software bugs, connectivity problems). Community members can provide solutions either virtually (through text/video advice) or via in-person meetups. Solvers are rewarded with cryptocurrency (a native token called FIX) based on user acceptance or community voting. This solves real-world problems by democratizing tech support, reducing reliance on centralized customer service (which is often slow, expensive, or inaccessible), and incentivizing peer-to-peer help in underserved areas. It empowers users in regions with limited access to official repair services, fosters community building, and uses blockchain for transparent rewards and reputation.

Key features:
- **Decentralized Posting and Solving**: Users post issues with optional bounties; solvers submit responses.
- **Reward Mechanism**: Crypto rewards (FIX tokens) for accepted solutions, escrowed and released upon verification.
- **Virtual and In-Person Options**: Virtual advice is on-chain; in-person meetups are coordinated off-chain but confirmed on-chain.
- **Reputation System**: Builds trust through on-chain scores to prevent spam.
- **Governance**: Token holders vote on platform upgrades.
- **Real-World Impact**: Addresses phone repair accessibility, reduces e-waste by enabling fixes, and supports local economies via meetups.

The project involves 6 core smart contracts (written in Clarity) to handle tokenomics, user interactions, and security.

## Tech Stack
- **Blockchain**: Stacks (Bitcoin-secured Layer 2).
- **Smart Contract Language**: Clarity (secure, decidable language).
- **Token Standard**: SIP-010 Fungible Token for FIX.
- **Frontend Integration**: Not included here; assume a dApp built with React/STX wallet (e.g., Hiro Wallet).
- **Off-Chain Components**: IPFS for storing detailed complaint/solution media; geolocation APIs for meetups (integrated via oracles if needed).

## Smart Contracts
The project consists of the following 6 Clarity smart contracts. Each is designed to be modular, secure, and composable. Contracts are stored in the `contracts/` directory (simulated here as code blocks).

### 1. fix-token.clar (Fungible Token Contract)
This contract implements the SIP-010 standard for the FIX token, used for rewards and governance.

```clarity
;; fix-token.clar

(define-fungible-token fix-token u1000000000) ;; Total supply: 1 billion

(define-constant contract-owner tx-sender)

(define-public (transfer (amount uint) (sender principal) (recipient principal))
  (ft-transfer? fix-token amount sender recipient)
)

(define-public (mint (amount uint) (recipient principal))
  (begin
    (asserts! (is-eq tx-sender contract-owner) (err u100)) ;; Only owner can mint
    (ft-mint? fix-token amount recipient)
  )
)

(define-public (burn (amount uint) (sender principal))
  (ft-burn? fix-token amount sender)
)

(define-read-only (get-balance (account principal))
  (ft-get-balance fix-token account)
)

(define-read-only (get-total-supply)
  (ft-get-supply fix-token)
)
```

### 2. user-registry.clar (User Registration and Reputation)
Handles user profiles and reputation scores to build trust.

```clarity
;; user-registry.clar

(define-map users principal { reputation: uint, registered-at: uint })
(define-map reputation-events { user: principal, event-id: uint } { score-change: int, reason: (string-ascii 100) })

(define-constant err-not-registered u101)
(define-constant err-unauthorized u102)

(define-public (register-user)
  (begin
    (map-set users tx-sender { reputation: u0, registered-at: block-height })
    (ok true)
  )
)

(define-public (update-reputation (user principal) (change int) (reason (string-ascii 100)))
  (let ((current (default-to { reputation: u0, registered-at: u0 } (map-get? users user))))
    (asserts! (is-eq tx-sender (contract-call? .governance get-dao-address)) (err err-unauthorized)) ;; Only governance can update
    (map-set users user { reputation: (if (> change 0) (+ (get reputation current) (u128-to-uint change)) (- (get reputation current) (u128-to-uint (abs change)))), registered-at: (get registered-at current) })
    (ok true)
  )
)

(define-read-only (get-user-reputation (user principal))
  (let ((data (map-get? users user))) 
    (match data some-val (get reputation some-val) u0)
  )
)
```

### 3. complaint-registry.clar (Posting Complaints)
Allows users to post phone issues with optional bounties.

```clarity
;; complaint-registry.clar

(define-map complaints uint { poster: principal, description: (string-utf8 500), bounty: uint, status: (string-ascii 20), created-at: uint })
(define-data-var next-id uint u1)

(define-constant status-open "open")
(define-constant status-solved "solved")
(define-constant err-invalid-bounty u103)

(define-public (post-complaint (description (string-utf8 500)) (bounty uint))
  (let ((id (var-get next-id)))
    (asserts! (>= bounty u0) (err err-invalid-bounty))
    (if (> bounty u0)
      (try! (contract-call? .bounty-escrow escrow-bounty id bounty tx-sender))
      true
    )
    (map-set complaints id { poster: tx-sender, description: description, bounty: bounty, status: status-open, created-at: block-height })
    (var-set next-id (+ id u1))
    (ok id)
  )
)

(define-public (mark-solved (complaint-id uint))
  (let ((complaint (unwrap! (map-get? complaints complaint-id) (err u104))))
    (asserts! (is-eq tx-sender (get poster complaint)) (err err-unauthorized))
    (map-set complaints complaint-id (merge complaint { status: status-solved }))
    (ok true)
  )
)

(define-read-only (get-complaint (id uint))
  (map-get? complaints id)
)
```

### 4. solution-submission.clar (Submitting Solutions)
Solvers submit virtual advice or propose meetups.

```clarity
;; solution-submission.clar

(define-map solutions { complaint-id: uint, solution-id: uint } { solver: principal, advice: (string-utf8 1000), is-in-person: bool, meetup-location: (optional (string-ascii 100)), accepted: bool })
(define-map solution-count uint uint)

(define-public (submit-solution (complaint-id uint) (advice (string-utf8 1000)) (is-in-person bool) (meetup-location (optional (string-ascii 100))))
  (let ((count (default-to u0 (map-get? solution-count complaint-id)))
        (complaint (unwrap! (map-get? .complaint-registry complaints complaint-id) (err u105))))
    (asserts! (is-eq (get status complaint) "open") (err u106))
    (map-set solutions { complaint-id: complaint-id, solution-id: count } { solver: tx-sender, advice: advice, is-in-person: is-in-person, meetup-location: meetup-location, accepted: false })
    (map-set solution-count complaint-id (+ count u1))
    (ok count)
  )
)

(define-public (accept-solution (complaint-id uint) (solution-id uint))
  (let ((solution (unwrap! (map-get? solutions { complaint-id: complaint-id, solution-id: solution-id }) (err u107)))
        (complaint (unwrap! (map-get? .complaint-registry complaints complaint-id) (err u105))))
    (asserts! (is-eq tx-sender (get poster complaint)) (err err-unauthorized))
    (map-set solutions { complaint-id: complaint-id, solution-id: solution-id } (merge solution { accepted: true }))
    (try! (contract-call? .bounty-escrow release-bounty complaint-id (get solver solution)))
    (try! (contract-call? .user-registry update-reputation (get solver solution) 10 "solution-accepted"))
    (try! (contract-call? .complaint-registry mark-solved complaint-id))
    (ok true)
  )
)
```

### 5. bounty-escrow.clar (Escrow for Rewards)
Secures bounties in escrow until solutions are accepted.

```clarity
;; bounty-escrow.clar

(define-map escrows uint { amount: uint, depositor: principal })

(define-public (escrow-bounty (id uint) (amount uint) (depositor principal))
  (begin
    (try! (contract-call? .fix-token transfer amount depositor (as-contract tx-sender)))
    (map-set escrows id { amount: amount, depositor: depositor })
    (ok true)
  )
)

(define-public (release-bounty (id uint) (recipient principal))
  (let ((escrow (unwrap! (map-get? escrows id) (err u108))))
    (as-contract (try! (contract-call? .fix-token transfer (get amount escrow) tx-sender recipient)))
    (map-delete escrows id)
    (ok true)
  )
)

(define-public (refund-bounty (id uint))
  (let ((escrow (unwrap! (map-get? escrows id) (err u108))))
    (asserts! (is-eq tx-sender (get depositor escrow)) (err err-unauthorized))
    (as-contract (try! (contract-call? .fix-token transfer (get amount escrow) tx-sender (get depositor escrow))))
    (map-delete escrows id)
    (ok true)
  )
)
```

### 6. governance.clar (DAO Governance)
Allows token holders to vote on proposals (e.g., platform fees, upgrades).

```clarity
;; governance.clar

(define-map proposals uint { proposer: principal, description: (string-utf8 500), votes-for: uint, votes-against: uint, end-block: uint, executed: bool })
(define-data-var next-proposal-id uint u1)
(define-data-var dao-address principal tx-sender)

(define-public (create-proposal (description (string-utf8 500)) (end-block uint))
  (let ((id (var-get next-proposal-id)))
    (asserts! (>= (contract-call? .fix-token get-balance tx-sender) u1000) (err u109)) ;; Min stake to propose
    (map-set proposals id { proposer: tx-sender, description: description, votes-for: u0, votes-against: u0, end-block: end-block, executed: false })
    (var-set next-proposal-id (+ id u1))
    (ok id)
  )
)

(define-public (vote (proposal-id uint) (vote-for bool))
  (let ((proposal (unwrap! (map-get? proposals proposal-id) (err u110)))
        (balance (contract-call? .fix-token get-balance tx-sender)))
    (asserts! (< block-height (get end-block proposal)) (err u111))
    (if vote-for
      (map-set proposals proposal-id (merge proposal { votes-for: (+ (get votes-for proposal) balance) }))
      (map-set proposals proposal-id (merge proposal { votes-against: (+ (get votes-against proposal) balance) }))
    )
    (ok true)
  )
)

(define-public (execute-proposal (proposal-id uint))
  (let ((proposal (unwrap! (map-get? proposals proposal-id) (err u110))))
    (asserts! (> block-height (get end-block proposal)) (err u112))
    (asserts! (> (get votes-for proposal) (get votes-against proposal)) (err u113))
    (map-set proposals proposal-id (merge proposal { executed: true }))
    ;; Execution logic would call other contracts; placeholder for now
    (ok true)
  )
)

(define-read-only (get-dao-address)
  (var-get dao-address)
)
```

## Deployment Instructions
1. Install Clarity tools (e.g., Clarinet for local testing).
2. Deploy contracts in order: fix-token, user-registry, complaint-registry, solution-submission, bounty-escrow, governance.
3. Use `clarinet deploy` or Stacks CLI for mainnet.
4. Mint initial FIX tokens to bootstrap liquidity.
5. Integrate with a frontend for user interaction.

## Testing
- Use Clarinet for unit tests (e.g., test posting a complaint, submitting a solution, releasing bounty).
- Simulate scenarios: Virtual fix, in-person proposal, reputation updates.

## Future Enhancements
- Oracle integration for verifying in-person meetups.
- NFT badges for top solvers.
- Integration with Bitcoin L2 for cross-chain rewards.

## License
MIT License. This project is open-source; contributions welcome!