import { describe, expect, it, beforeEach } from "vitest";

// Interfaces for type safety
interface ClarityResponse<T> {
  ok: boolean;
  value: T | number; // number for error codes when ok: false
}

interface EscrowRecord {
  complaintId: number;
  amount: number;
  depositor: string;
  timeoutBlock: number;
  state: string;
  approvers: string[];
  approvals: number;
  requiredApprovals: number;
}

interface DisputeRecord {
  resolver: string;
  reason: string;
  resolved: boolean;
}

interface ComplaintRecord {
  poster: string;
}

interface ContractState {
  escrows: Map<number, EscrowRecord>;
  disputes: Map<number, DisputeRecord>;
  paused: boolean;
  admin: string;
  platformFeePercent: number;
}

// Mock contract implementation
class BountyEscrowMock {
  private state: ContractState = {
    escrows: new Map(),
    disputes: new Map(),
    paused: false,
    admin: "deployer",
    platformFeePercent: 5,
  };

  private ERR_UNAUTHORIZED = 100;
  private ERR_PAUSED = 101;
  private ERR_INVALID_AMOUNT = 102;
  private ERR_INVALID_COMPLAINT = 103;
  private ERR_ALREADY_ESCROWED = 104;
  private ERR_NOT_ESCROWED = 105;
  private ERR_TIMEOUT_NOT_REACHED = 106;
  private ERR_INVALID_STATE = 111;
  private ERR_APPROVAL_REQUIRED = 110;
  private ERR_INVALID_APPROVER = 109;
  private ERR_INVALID_FEE = 108;
  private DEFAULT_TIMEOUT = 1440;
  private MAX_FEE_PERCENT = 10;
  private currentBlockHeight = 100; // Mock block height
  private FEE_RECIPIENT = "fee-recipient";

  // Mock external calls
  private mockTokenBalances: Map<string, number> = new Map([
    ["deployer", 10000],
    ["contract", 0],
    ["fee-recipient", 0],
    ["user1", 10000],
    ["user2", 0],
  ]);
  private mockComplaints: Map<number, ComplaintRecord> = new Map([[1, { poster: "user1" }]]);
  private mockSolvers: Map<number, Set<string>> = new Map([[1, new Set(["user2"])]]);
  private mockReputationUpdates: Map<string, number> = new Map();

  // Public method to access balances
  getTokenBalance(account: string): ClarityResponse<number> {
    return { ok: true, value: this.mockTokenBalances.get(account) ?? 0 };
  }

  setMockBlockHeight(height: number) {
    this.currentBlockHeight = height;
  }

  private mockTransferToken(amount: number, sender: string, recipient: string): ClarityResponse<boolean> {
    const senderBalance = this.mockTokenBalances.get(sender) ?? 0;
    if (senderBalance < amount) {
      return { ok: false, value: this.ERR_INVALID_AMOUNT };
    }
    this.mockTokenBalances.set(sender, senderBalance - amount);
    const recipientBalance = this.mockTokenBalances.get(recipient) ?? 0;
    this.mockTokenBalances.set(recipient, recipientBalance + amount);
    return { ok: true, value: true };
  }

  private mockGetComplaint(complaintId: number): ClarityResponse<ComplaintRecord | null> {
    const complaint = this.mockComplaints.get(complaintId);
    return { ok: true, value: complaint ?? null };
  }

  private mockIsSolver(complaintId: number, user: string): boolean {
    return (this.mockSolvers.get(complaintId) ?? new Set()).has(user);
  }

  private mockUpdateReputation(user: string, change: number): ClarityResponse<boolean> {
    const current = this.mockReputationUpdates.get(user) ?? 0;
    this.mockReputationUpdates.set(user, current + change);
    return { ok: true, value: true };
  }

  escrowBounty(
    caller: string,
    complaintId: number,
    amount: number,
    timeout?: number,
    approvers?: string[],
    requiredApprovals: number = 1
  ): ClarityResponse<boolean> {
    if (this.state.paused) {
      return { ok: false, value: this.ERR_PAUSED };
    }
    const complaintResponse = this.mockGetComplaint(complaintId);
    if (!complaintResponse.ok || complaintResponse.value === null) {
      return { ok: false, value: this.ERR_INVALID_COMPLAINT };
    }
    if (amount <= 0) {
      return { ok: false, value: this.ERR_INVALID_AMOUNT };
    }
    if (this.state.escrows.has(complaintId)) {
      return { ok: false, value: this.ERR_ALREADY_ESCROWED };
    }
    if (approvers && requiredApprovals > approvers.length) {
      return { ok: false, value: this.ERR_INVALID_APPROVER };
    }
    const transferResult = this.mockTransferToken(amount, caller, "contract");
    if (!transferResult.ok) {
      return transferResult;
    }
    const actualTimeout = timeout ? this.currentBlockHeight + timeout : this.currentBlockHeight + this.DEFAULT_TIMEOUT;
    this.state.escrows.set(complaintId, {
      complaintId,
      amount,
      depositor: caller,
      timeoutBlock: actualTimeout,
      state: "active",
      approvers: approvers ?? [],
      approvals: 0,
      requiredApprovals,
    });
    return { ok: true, value: true };
  }

  releaseBounty(caller: string, complaintId: number, recipient: string): ClarityResponse<boolean> {
    if (this.state.paused) {
      return { ok: false, value: this.ERR_PAUSED };
    }
    const escrow = this.state.escrows.get(complaintId);
    if (!escrow) {
      return { ok: false, value: this.ERR_NOT_ESCROWED };
    }
    const complaintResponse = this.mockGetComplaint(complaintId);
    if (!complaintResponse.ok || complaintResponse.value === null || typeof complaintResponse.value === "number") {
      return { ok: false, value: this.ERR_INVALID_COMPLAINT };
    }
    const complaint = complaintResponse.value as ComplaintRecord;
    if (escrow.state !== "active") {
      return { ok: false, value: this.ERR_INVALID_STATE };
    }
    if (caller !== complaint.poster) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    if (escrow.approvals < escrow.requiredApprovals) {
      return { ok: false, value: this.ERR_APPROVAL_REQUIRED };
    }
    const fee = (escrow.amount * this.state.platformFeePercent) / 100;
    const netAmount = escrow.amount - fee;
    const releaseTransfer = this.mockTransferToken(netAmount, "contract", recipient);
    if (!releaseTransfer.ok) {
      return releaseTransfer;
    }
    const feeTransfer = this.mockTransferToken(fee, "contract", this.FEE_RECIPIENT);
    if (!feeTransfer.ok) {
      return feeTransfer;
    }
    escrow.state = "released";
    this.state.escrows.set(complaintId, escrow);
    this.mockUpdateReputation(recipient, 10);
    return { ok: true, value: true };
  }

  refundBounty(caller: string, complaintId: number): ClarityResponse<boolean> {
    if (this.state.paused) {
      return { ok: false, value: this.ERR_PAUSED };
    }
    const escrow = this.state.escrows.get(complaintId);
    if (!escrow) {
      return { ok: false, value: this.ERR_NOT_ESCROWED };
    }
    if (escrow.state !== "active") {
      return { ok: false, value: this.ERR_INVALID_STATE };
    }
    if (caller !== escrow.depositor) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    if (this.currentBlockHeight <= escrow.timeoutBlock) {
      return { ok: false, value: this.ERR_TIMEOUT_NOT_REACHED };
    }
    const transferResult = this.mockTransferToken(escrow.amount, "contract", escrow.depositor);
    if (!transferResult.ok) {
      return transferResult;
    }
    escrow.state = "refunded";
    this.state.escrows.set(complaintId, escrow);
    return { ok: true, value: true };
  }

  approveRelease(caller: string, complaintId: number): ClarityResponse<boolean> {
    if (this.state.paused) {
      return { ok: false, value: this.ERR_PAUSED };
    }
    const escrow = this.state.escrows.get(complaintId);
    if (!escrow) {
      return { ok: false, value: this.ERR_NOT_ESCROWED };
    }
    if (escrow.state !== "active") {
      return { ok: false, value: this.ERR_INVALID_STATE };
    }
    if (!escrow.approvers.includes(caller)) {
      return { ok: false, value: this.ERR_INVALID_APPROVER };
    }
    escrow.approvals += 1;
    this.state.escrows.set(complaintId, escrow);
    return { ok: true, value: true };
  }

  initiateDispute(caller: string, complaintId: number, reason: string): ClarityResponse<boolean> {
    if (this.state.paused) {
      return { ok: false, value: this.ERR_PAUSED };
    }
    const escrow = this.state.escrows.get(complaintId);
    if (!escrow) {
      return { ok: false, value: this.ERR_NOT_ESCROWED };
    }
    if (escrow.state !== "active") {
      return { ok: false, value: this.ERR_INVALID_STATE };
    }
    const isDepositor = caller === escrow.depositor;
    const isSolver = this.mockIsSolver(complaintId, caller);
    if (!isDepositor && !isSolver) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    this.state.disputes.set(complaintId, { resolver: caller, reason, resolved: false });
    escrow.state = "disputed";
    this.state.escrows.set(complaintId, escrow);
    return { ok: true, value: true };
  }

  resolveDispute(caller: string, complaintId: number, releaseTo: string, refundPercent: number): ClarityResponse<boolean> {
    if (caller !== this.state.admin) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    const escrow = this.state.escrows.get(complaintId);
    if (!escrow) {
      return { ok: false, value: this.ERR_NOT_ESCROWED };
    }
    const dispute = this.state.disputes.get(complaintId);
    if (!dispute || escrow.state !== "disputed") {
      return { ok: false, value: this.ERR_INVALID_STATE };
    }
    if (refundPercent > 100) {
      return { ok: false, value: this.ERR_INVALID_FEE };
    }
    const refundAmount = (escrow.amount * refundPercent) / 100;
    const releaseAmount = escrow.amount - refundAmount;
    const releaseTransfer = this.mockTransferToken(releaseAmount, "contract", releaseTo);
    if (!releaseTransfer.ok) {
      return releaseTransfer;
    }
    const refundTransfer = this.mockTransferToken(refundAmount, "contract", escrow.depositor);
    if (!refundTransfer.ok) {
      return refundTransfer;
    }
    escrow.state = "released";
    this.state.escrows.set(complaintId, escrow);
    dispute.resolved = true;
    this.state.disputes.set(complaintId, dispute);
    return { ok: true, value: true };
  }

  setPlatformFee(caller: string, newFee: number): ClarityResponse<boolean> {
    if (caller !== this.state.admin) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    if (newFee > this.MAX_FEE_PERCENT) {
      return { ok: false, value: this.ERR_INVALID_FEE };
    }
    this.state.platformFeePercent = newFee;
    return { ok: true, value: true };
  }

  pause(caller: string): ClarityResponse<boolean> {
    if (caller !== this.state.admin) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    this.state.paused = true;
    return { ok: true, value: true };
  }

  unpause(caller: string): ClarityResponse<boolean> {
    if (caller !== this.state.admin) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    this.state.paused = false;
    return { ok: true, value: true };
  }

  transferAdmin(caller: string, newAdmin: string): ClarityResponse<boolean> {
    if (caller !== this.state.admin) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    this.state.admin = newAdmin;
    return { ok: true, value: true };
  }

  getEscrow(complaintId: number): ClarityResponse<EscrowRecord | null> {
    return { ok: true, value: this.state.escrows.get(complaintId) ?? null };
  }

  getDispute(complaintId: number): ClarityResponse<DisputeRecord | null> {
    return { ok: true, value: this.state.disputes.get(complaintId) ?? null };
  }

  getPlatformFee(): ClarityResponse<number> {
    return { ok: true, value: this.state.platformFeePercent };
  }

  getPaused(): ClarityResponse<boolean> {
    return { ok: true, value: this.state.paused };
  }

  getAdmin(): ClarityResponse<string> {
    return { ok: true, value: this.state.admin };
  }
}

// Test setup
const accounts = {
  deployer: "deployer",
  user1: "user1",
  user2: "user2",
  approver1: "approver1",
  approver2: "approver2",
  feeRecipient: "fee-recipient",
};

describe("BountyEscrow Contract", () => {
  let contract: BountyEscrowMock;

  beforeEach(() => {
    contract = new BountyEscrowMock();
    contract.setMockBlockHeight(100);
  });

  it("should allow depositing bounty into escrow", () => {
    const escrowResult = contract.escrowBounty(accounts.user1, 1, 1000);
    expect(escrowResult).toEqual({ ok: true, value: true });
    const escrowResponse = contract.getEscrow(1);
    expect(escrowResponse.ok).toBe(true);
    const escrow = escrowResponse.value as EscrowRecord | null;
    expect(escrow).toEqual(
      expect.objectContaining({ amount: 1000, depositor: accounts.user1, state: "active" })
    );
  });

  it("should prevent depositing with invalid complaint", () => {
    const escrowResult = contract.escrowBounty(accounts.user1, 999, 1000);
    expect(escrowResult).toEqual({ ok: false, value: 103 });
  });

  it("should require approvals for multi-approver escrows", () => {
    contract.escrowBounty(accounts.user1, 1, 1000, undefined, [accounts.approver1, accounts.approver2], 2);
    const releaseEarly = contract.releaseBounty(accounts.user1, 1, accounts.user2);
    expect(releaseEarly).toEqual({ ok: false, value: 110 }); // Expect ERR_APPROVAL_REQUIRED
    contract.approveRelease(accounts.approver1, 1);
    contract.approveRelease(accounts.approver2, 1);
    const releaseResult = contract.releaseBounty(accounts.user1, 1, accounts.user2);
    expect(releaseResult).toEqual({ ok: true, value: true });
    const escrowResponse = contract.getEscrow(1);
    expect(escrowResponse.ok).toBe(true);
    const escrow = escrowResponse.value as EscrowRecord | null;
    if (!escrow) throw new Error("Escrow not found");
    expect(escrow.state).toBe("released");
  });

  it("should prevent refund before timeout", () => {
    contract.escrowBounty(accounts.user1, 1, 1000);
    const refundResult = contract.refundBounty(accounts.user1, 1);
    expect(refundResult).toEqual({ ok: false, value: 106 });
  });

  it("should allow initiating dispute by depositor or solver", () => {
    contract.escrowBounty(accounts.user1, 1, 1000);
    const disputeResult = contract.initiateDispute(accounts.user1, 1, "Invalid solution");
    expect(disputeResult).toEqual({ ok: true, value: true });
    const escrowResponse = contract.getEscrow(1);
    expect(escrowResponse.ok).toBe(true);
    const escrow = escrowResponse.value as EscrowRecord | null;
    if (!escrow) throw new Error("Escrow not found");
    expect(escrow.state).toBe("disputed");
  });

  it("should allow admin to set platform fee", () => {
    const setFee = contract.setPlatformFee(accounts.deployer, 8);
    expect(setFee).toEqual({ ok: true, value: true });
    expect(contract.getPlatformFee()).toEqual({ ok: true, value: 8 });
  });

  it("should prevent invalid fee setting", () => {
    const setFee = contract.setPlatformFee(accounts.deployer, 15);
    expect(setFee).toEqual({ ok: false, value: 108 });
  });

  it("should pause and unpause contract", () => {
    const pause = contract.pause(accounts.deployer);
    expect(pause).toEqual({ ok: true, value: true });
    expect(contract.getPaused()).toEqual({ ok: true, value: true });

    const escrowDuringPause = contract.escrowBounty(accounts.user1, 1, 1000);
    expect(escrowDuringPause).toEqual({ ok: false, value: 101 });

    const unpause = contract.unpause(accounts.deployer);
    expect(unpause).toEqual({ ok: true, value: true });
    expect(contract.getPaused()).toEqual({ ok: true, value: false });
  });

  it("should allow admin transfer", () => {
    const transferAdmin = contract.transferAdmin(accounts.deployer, accounts.user1);
    expect(transferAdmin).toEqual({ ok: true, value: true });
    expect(contract.getAdmin()).toEqual({ ok: true, value: accounts.user1 });
  });

  it("should prevent non-admin from pausing", () => {
    const pause = contract.pause(accounts.user1);
    expect(pause).toEqual({ ok: false, value: 100 });
  });
});