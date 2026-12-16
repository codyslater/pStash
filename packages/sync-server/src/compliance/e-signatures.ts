import crypto from "node:crypto";
import { assertPermission, type AuthPrincipal } from "../auth/rbac";
import { type MaterializedDocument } from "../crdt/doc-engine";
import { AuditChainStore, canonicalizeJson } from "./audit-chain";

export type RecordLockState = "draft" | "in_review" | "witnessed" | "locked";

export type SignatureMeaning = "Author" | "Reviewer" | "QA_Approver";

export type StepUpMethod = "password" | "totp" | "webauthn" | "oidc_acr";

export interface StepUpProof {
  method: StepUpMethod;
  credential: string;
}

export interface TsaTimestampToken {
  policyOid: string;
  genTime: string;
  serialNumber: string;
  messageImprintSha256: string;
  tsaAuthority: string;
  signatureHex: string;
}

export interface ElectronicSignatureRecord {
  id: string;
  orgId: string;
  workspaceId: string;
  docId: string;
  fromState: RecordLockState;
  toState: RecordLockState;
  meaning: SignatureMeaning;
  signerId: string;
  signerName: string;
  signerEmail: string;
  stepUpMethod: StepUpMethod;
  stepUpVerifiedAt: string;
  contentSha256: string;
  manifestSha256: string;
  prevSigHash: string;
  sigHash: string;
  tsaToken?: TsaTimestampToken;
  signedAt: string;
}

export interface ArchivalSignatureManifest {
  manifestVersion: "1.0";
  orgId: string;
  workspaceId: string;
  docId: string;
  currentState: RecordLockState;
  contentSha256: string;
  signatures: ElectronicSignatureRecord[];
  manifestSha256: string;
  generatedAt: string;
}

export class SignatureWorkflowError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "SignatureWorkflowError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface StepUpVerifier {
  verify(userId: string, proof: StepUpProof): Promise<boolean>;
}

/**
 * Verifies user step-up credentials using scrypt password digests or HMAC TOTP/challenge tokens.
 */
export class InMemoryStepUpVerifier implements StepUpVerifier {
  private readonly passwordHashes = new Map<string, string>();
  private readonly totpSecrets = new Map<string, string>();

  registerPassword(userId: string, password: string): void {
    const salt = crypto.randomBytes(16).toString("hex");
    const derived = crypto.scryptSync(password, salt, 32).toString("hex");
    this.passwordHashes.set(userId, `${salt}:${derived}`);
  }

  registerTotpSecret(userId: string, secret: string): void {
    this.totpSecrets.set(userId, secret);
  }

  async verify(userId: string, proof: StepUpProof): Promise<boolean> {
    if (!proof || !proof.credential) return false;

    if (proof.method === "password") {
      const stored = this.passwordHashes.get(userId);
      if (!stored) return false;
      const [salt, expectedHex] = stored.split(":");
      if (!salt || !expectedHex) return false;
      const derived = crypto.scryptSync(proof.credential, salt, 32);
      const expected = Buffer.from(expectedHex, "hex");
      return (
        derived.length === expected.length &&
        crypto.timingSafeEqual(derived, expected)
      );
    }

    if (proof.method === "totp") {
      const secret = this.totpSecrets.get(userId);
      if (!secret) return false;
      const expected = crypto
        .createHmac("sha256", secret)
        .update("pstash-stepup-totp")
        .digest("hex")
        .slice(0, 6);
      return proof.credential === expected;
    }

    return false;
  }
}

export interface TsaSigner {
  stamp(messageImprintSha256: string): TsaTimestampToken;
}

export class LocalTsaSigner implements TsaSigner {
  private readonly authority: string;
  private readonly signingSecret: string;

  constructor(authority = "urn:pstash:local-tsa", signingSecret = "pstash-tsa-key") {
    this.authority = authority;
    this.signingSecret = signingSecret;
  }

  stamp(messageImprintSha256: string): TsaTimestampToken {
    const genTime = new Date().toISOString();
    const serialNumber = crypto.randomBytes(8).toString("hex");
    const policyOid = "1.3.6.1.4.1.55555.1.1";
    const sigHex = crypto
      .createHmac("sha256", this.signingSecret)
      .update(`${policyOid}|${genTime}|${serialNumber}|${messageImprintSha256}`)
      .digest("hex");

    return {
      policyOid,
      genTime,
      serialNumber,
      messageImprintSha256,
      tsaAuthority: this.authority,
      signatureHex: sigHex,
    };
  }
}

interface TransitionSpec {
  from: RecordLockState;
  to: RecordLockState;
  requiredMeaning: SignatureMeaning;
  requiredPermission:
    | "signature:submit_review"
    | "signature:witness"
    | "signature:lock";
}

const ALLOWED_TRANSITIONS: readonly TransitionSpec[] = [
  {
    from: "draft",
    to: "in_review",
    requiredMeaning: "Author",
    requiredPermission: "signature:submit_review",
  },
  {
    from: "in_review",
    to: "witnessed",
    requiredMeaning: "Reviewer",
    requiredPermission: "signature:witness",
  },
  {
    from: "witnessed",
    to: "locked",
    requiredMeaning: "QA_Approver",
    requiredPermission: "signature:lock",
  },
];

export function computeDocumentContentDigest(doc: MaterializedDocument): string {
  const canonical = canonicalizeJson({
    docId: doc.docId,
    orgId: doc.orgId,
    workspaceId: doc.workspaceId,
    docType: doc.docType,
    fields: doc.fields,
    blocks: doc.blocks,
    vectorClock: doc.vectorClock,
  });
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}

export class ElectronicSignatureService {
  private readonly states = new Map<string, RecordLockState>();
  private readonly signatures = new Map<string, ElectronicSignatureRecord[]>();
  private readonly manifests = new Map<string, ArchivalSignatureManifest>();
  private readonly stepUpVerifier: StepUpVerifier;
  private readonly auditStore: AuditChainStore;
  private readonly tsaSigner?: TsaSigner;
  private readonly enforceDistinctWitness: boolean;

  constructor(params: {
    stepUpVerifier: StepUpVerifier;
    auditStore: AuditChainStore;
    tsaSigner?: TsaSigner;
    enforceDistinctWitness?: boolean;
  }) {
    this.stepUpVerifier = params.stepUpVerifier;
    this.auditStore = params.auditStore;
    this.tsaSigner = params.tsaSigner;
    this.enforceDistinctWitness = params.enforceDistinctWitness ?? true;
  }

  private key(orgId: string, workspaceId: string, docId: string): string {
    return `${orgId}:${workspaceId}:${docId}`;
  }

  getState(orgId: string, workspaceId: string, docId: string): RecordLockState {
    return this.states.get(this.key(orgId, workspaceId, docId)) ?? "draft";
  }

  isLocked(orgId: string, workspaceId: string, docId: string): boolean {
    return this.getState(orgId, workspaceId, docId) === "locked";
  }

  getSignatures(
    orgId: string,
    workspaceId: string,
    docId: string,
  ): ElectronicSignatureRecord[] {
    return structuredClone(
      this.signatures.get(this.key(orgId, workspaceId, docId)) ?? [],
    );
  }

  getManifest(
    orgId: string,
    workspaceId: string,
    docId: string,
  ): ArchivalSignatureManifest | null {
    const manifest = this.manifests.get(this.key(orgId, workspaceId, docId));
    return manifest ? structuredClone(manifest) : null;
  }

  async signAndTransition(params: {
    principal: AuthPrincipal;
    document: MaterializedDocument;
    targetState: RecordLockState;
    meaning: SignatureMeaning;
    stepUp: StepUpProof;
    reasonForChange: string;
    includeTsaTimestamp?: boolean;
  }): Promise<{
    signature: ElectronicSignatureRecord;
    manifest: ArchivalSignatureManifest;
    state: RecordLockState;
  }> {
    const { principal, document, targetState, meaning, stepUp, reasonForChange } =
      params;
    const { orgId, workspaceId, docId } = document;
    const k = this.key(orgId, workspaceId, docId);
    const currentState = this.getState(orgId, workspaceId, docId);

    if (currentState === "locked") {
      throw new SignatureWorkflowError(
        423,
        "document_locked",
        `Document '${docId}' is locked and cannot accept new signatures or transitions`,
      );
    }

    const spec = ALLOWED_TRANSITIONS.find(
      (t) => t.from === currentState && t.to === targetState,
    );
    if (!spec) {
      throw new SignatureWorkflowError(
        409,
        "invalid_state_transition",
        `Invalid signature transition '${currentState}' -> '${targetState}'`,
      );
    }

    if (spec.requiredMeaning !== meaning) {
      throw new SignatureWorkflowError(
        422,
        "invalid_signature_meaning",
        `Transition '${currentState}' -> '${targetState}' requires meaning '${spec.requiredMeaning}', got '${meaning}'`,
      );
    }

    assertPermission(principal, spec.requiredPermission);

    const existingSigs = this.signatures.get(k) ?? [];
    if (
      this.enforceDistinctWitness &&
      targetState === "witnessed" &&
      existingSigs.some(
        (s) => s.meaning === "Author" && s.signerId === principal.userId,
      )
    ) {
      throw new SignatureWorkflowError(
        403,
        "witness_separation_of_duty",
        "21 CFR Part 11 separation of duty: Author cannot witness their own record",
      );
    }

    if (!reasonForChange || !reasonForChange.trim()) {
      throw new SignatureWorkflowError(
        422,
        "missing_reason_for_change",
        "reasonForChange is required for electronic signature execution",
      );
    }

    const stepUpOk = await this.stepUpVerifier.verify(principal.userId, stepUp);
    if (!stepUpOk) {
      throw new SignatureWorkflowError(
        401,
        "step_up_failed",
        "Step-up re-authentication verification failed",
      );
    }

    const signedAt = new Date().toISOString();
    const contentSha256 = computeDocumentContentDigest(document);
    const prevSigHash =
      existingSigs.length === 0
        ? "0".repeat(64)
        : existingSigs[existingSigs.length - 1].sigHash;

    const tsaToken =
      params.includeTsaTimestamp !== false && this.tsaSigner
        ? this.tsaSigner.stamp(contentSha256)
        : undefined;

    const sigPreimage = canonicalizeJson({
      orgId,
      workspaceId,
      docId,
      fromState: currentState,
      toState: targetState,
      meaning,
      signerId: principal.userId,
      signerEmail: principal.email,
      stepUpMethod: stepUp.method,
      contentSha256,
      prevSigHash,
      signedAt,
    });
    const sigHash = crypto
      .createHash("sha256")
      .update(sigPreimage, "utf8")
      .digest("hex");

    const preliminaryRecord: ElectronicSignatureRecord = {
      id: crypto.randomUUID(),
      orgId,
      workspaceId,
      docId,
      fromState: currentState,
      toState: targetState,
      meaning,
      signerId: principal.userId,
      signerName: principal.displayName,
      signerEmail: principal.email,
      stepUpMethod: stepUp.method,
      stepUpVerifiedAt: signedAt,
      contentSha256,
      manifestSha256: "",
      prevSigHash,
      sigHash,
      ...(tsaToken ? { tsaToken } : {}),
      signedAt,
    };

    const nextSigs = [...existingSigs, preliminaryRecord];
    const manifestBody = {
      manifestVersion: "1.0" as const,
      orgId,
      workspaceId,
      docId,
      currentState: targetState,
      contentSha256,
      signatures: nextSigs.map((s) => ({
        id: s.id,
        fromState: s.fromState,
        toState: s.toState,
        meaning: s.meaning,
        signerId: s.signerId,
        signerName: s.signerName,
        signerEmail: s.signerEmail,
        stepUpMethod: s.stepUpMethod,
        contentSha256: s.contentSha256,
        prevSigHash: s.prevSigHash,
        sigHash: s.sigHash,
        tsaToken: s.tsaToken ?? null,
        signedAt: s.signedAt,
      })),
      generatedAt: signedAt,
    };
    const manifestSha256 = crypto
      .createHash("sha256")
      .update(canonicalizeJson(manifestBody), "utf8")
      .digest("hex");

    preliminaryRecord.manifestSha256 = manifestSha256;

    const manifest: ArchivalSignatureManifest = {
      manifestVersion: "1.0",
      orgId,
      workspaceId,
      docId,
      currentState: targetState,
      contentSha256,
      signatures: nextSigs,
      manifestSha256,
      generatedAt: signedAt,
    };

    this.states.set(k, targetState);
    this.signatures.set(k, nextSigs);
    this.manifests.set(k, manifest);

    this.auditStore.append({
      orgId,
      workspaceId,
      actorId: principal.userId,
      actorName: principal.displayName,
      timestamp: signedAt,
      entityType: "electronic_signature",
      entityId: docId,
      action: `signature_transition_${currentState}_to_${targetState}`,
      before: { state: currentState },
      after: {
        state: targetState,
        meaning,
        contentSha256,
        manifestSha256,
        sigHash,
      },
      reasonForChange: reasonForChange.trim(),
    });

    return {
      signature: structuredClone(preliminaryRecord),
      manifest: structuredClone(manifest),
      state: targetState,
    };
  }
}
