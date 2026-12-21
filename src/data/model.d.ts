export type Sha1 = string;
export type Sha256 = `sha256:${string}`;
export type BundleJsonValue = null | string | number | boolean | BundleJsonValue[] | { readonly [key: string]: BundleJsonValue };
export type PickKind = 'interface' | 'implementation' | 'harness' | 'declaration' | 'runner' | 'runtime' | 'tool' | 'data' | 'artifact';
export type BundleMode = 'runtime' | 'source' | 'runtime-and-source';

export interface GitSource { type: 'git'; repository: string; url: string; commit: Sha1; treeDigest?: Sha256; subdirectory?: string }
export interface ArtifactSource { type: 'artifact'; uri: string; digest: Sha256; mediaType: string }
export interface InterfaceRequirement { interface: string; version: string; contractCommit?: Sha1 }
export interface OutputSelection { name: string; path: string; required?: boolean; kind?: 'runtime' | 'source' | 'metadata' | 'evidence' }
export interface CompositionPick { id: string; role: string; kind: PickKind; version?: string; exclusive: boolean; source: GitSource | ArtifactSource; fulfils?: readonly InterfaceRequirement[]; dependsOn?: readonly string[]; buildProfile?: string; outputs?: readonly OutputSelection[] }
export interface LockInput { name: string; digest: Sha256; mediaType: string }
export interface LockPolicy { network: 'off' | 'allowlist' | 'required'; allowedHosts?: readonly string[]; limits?: Readonly<Record<string, number>> }
export interface CompositionLock { form: 'bitagent.composition.lock/1'; compositionId: string; family: string; product: string; profile?: string; picks: readonly CompositionPick[]; inputs?: readonly LockInput[]; policy?: LockPolicy; digest?: Sha256 }

export interface BundleOutputOptions { archivePath: string; format: 'zip'; mode: BundleMode; includeEvidence: boolean; includeTestReports: boolean; rootDirectory: string }
export interface BundleBuildOptions { installDependencies: boolean; runTests: boolean; failOnTestFailure: boolean; cleanCheckout: boolean; cachePolicy: 'disabled' | 'read-only' | 'read-write'; sourceDateEpoch?: number }
export interface BundleVerificationOptions { verifyGitCommit: boolean; verifyTreeDigest: boolean; verifyInterfaceClaims: boolean; reopenArchive: boolean; maxArchiveBytes?: number }
export interface BundleExecutionOptions { workDirectory?: string; network: 'off' | 'allowlist' | 'required'; allowedHosts?: readonly string[]; timeoutMs?: number; environment?: Readonly<Record<string, string>> }
export interface BundleRequest { form: 'bitagent.composition.bundle-request/1'; lock: CompositionLock; expectedLockDigest?: Sha256; profile?: string; output: BundleOutputOptions; build?: BundleBuildOptions; verification?: BundleVerificationOptions; execution?: BundleExecutionOptions }

export interface BundleTool { repository: string; commit: Sha1; version: string }
export interface BundledComponent { pickId: string; role: string; kind: string; repository?: string; commit?: Sha1; sourceDigest?: Sha256; artifactDigest?: Sha256; buildProfile?: string; outputRoots: readonly string[] }
export interface BundledFile { path: string; size: number; sha256: Sha256; component?: string; kind: 'runtime' | 'source' | 'metadata' | 'evidence' | 'manifest'; type?: 'file' | 'symlink'; target?: string }
export interface BundleEntrypoint { name: string; path: string; component: string }
export interface BundleManifest { form: 'bitagent.composition.bundle/1'; bundleId: string; compositionId: string; family: string; product: string; lockDigest: Sha256; tool: BundleTool; mode: BundleMode; components: readonly BundledComponent[]; files: readonly BundledFile[]; entrypoints: readonly BundleEntrypoint[]; reproducibility: { mode: 'portable-source' | 'host-runtime' | 'pinned-runtime'; deterministicArchive: boolean; sourceDateEpoch: number; environmentPinned: boolean; limitations: readonly string[] } }
export type BundleFact = readonly [name: string, value: BundleJsonValue]
export type SlotMap<P> = Readonly<Record<string, readonly P[]>>
export type PortOrder = 'ordered' | 'set' | 'multiset'
export type IdentityRule =
  | { readonly kind: 'fact'; readonly name: string; readonly normalize?: 'none' | 'path' | 'string' | 'package' | 'digest' | 'lowercase' }
  | { readonly kind: 'digest' }
export interface SlotRule {
  readonly min: number;
  readonly max: number | 'many';
  readonly ordering: PortOrder;
  readonly identity?: IdentityRule;
  readonly expectedKinds?: readonly string[];
}
export interface KindSlotSchema {
  readonly ports: Readonly<Record<string, SlotRule>>;
  readonly unknownPorts: 'reject' | 'allow';
  readonly unknownPortRule?: SlotRule;
  readonly slotNameNormalization?: 'none' | 'path' | 'string' | 'package' | 'digest' | 'lowercase';
}
export interface DataPackContract {
  readonly form: 'bitspark.bundle-kind-contract/1';
  readonly kind: string;
  readonly logical: KindSlotSchema;
  readonly materialized: KindSlotSchema;
  readonly slotMode?: 'preserve' | 'augment' | 'replace';
}
export type BundleSlotSchemaResolver =
  | KindSlotSchema
  | DataPackContract
  | Readonly<Record<string, KindSlotSchema | DataPackContract>>
  | ((kind: string) => KindSlotSchema | DataPackContract | undefined)
export interface BundleDeclaration { kind: string; facts: readonly BundleFact[]; slots: SlotMap<BundleDeclaration> }
export interface DataPackDeclaration { kind: string; facts: readonly BundleFact[]; slots: SlotMap<DataPackDeclaration> }
export interface DataPackMaterialization { kind: string; facts: readonly BundleFact[]; slots: SlotMap<DataPackMaterialization> }

export interface StepEvidence { status: 'passed' | 'failed' | 'skipped'; operation: string; exitCode?: number; stdoutDigest?: Sha256; stderrDigest?: Sha256; durationMs?: number }
export interface OutputEvidence { name: string; path: string; sha256?: Sha256; bytes?: number; present: boolean }
export interface ComponentBuildResult { pickId: string; role: string; source: { repository?: string; commit?: Sha1; treeDigest?: Sha256; artifactDigest?: Sha256 }; status: 'succeeded' | 'failed' | 'skipped'; build?: StepEvidence; tests?: StepEvidence; outputs: readonly OutputEvidence[] }
export interface Diagnostic { code: string; message: string; pickId?: string; path?: string; details?: Readonly<Record<string, unknown>> }
export interface MachineFactValues { form: 'bitspark.machine-fact-values/v1'; facts: Readonly<Record<string, string>> }
export interface EnvironmentFingerprint extends MachineFactValues {}
export interface BundleResult { form: 'bitagent.composition.bundle-result/1'; resultId: string; status: 'succeeded' | 'failed'; startedAt: string; finishedAt: string; compositionId: string; lockDigest: Sha256; requestDigest: Sha256; tool: BundleTool; archive?: { path: string; sha256: Sha256; bytes: number; manifestDigest: Sha256 }; components: readonly ComponentBuildResult[]; diagnostics: readonly Diagnostic[]; environment: EnvironmentFingerprint; limitations: readonly string[] }

export interface AuditFinding { code: string; severity: 'error' | 'warning' | 'info'; message: string; subject?: string; details?: Readonly<Record<string, unknown>> }
export interface AuditSource { kind: 'repository' | 'lock' | 'result' | 'deployment'; reference: string; digest?: Sha256 }
export interface AuditReport { form: 'bitagent.composition.audit-report/1'; reportId: string; status: 'passed' | 'failed' | 'inconclusive'; startedAt: string; finishedAt: string; compositionId?: string; lockDigest?: Sha256; tool?: BundleTool; findings: readonly AuditFinding[]; sources: readonly AuditSource[]; limitations: readonly string[] }

export class CompositionValidationError extends TypeError { code: string; path?: string }
export const lockForm: 'bitagent.composition.lock/1';
export const bundleRequestForm: 'bitagent.composition.bundle-request/1';
export const bundleManifestForm: 'bitagent.composition.bundle/1';
export const bundleResultForm: 'bitagent.composition.bundle-result/1';
export const auditReportForm: 'bitagent.composition.audit-report/1';
export const sourcesForm: 'bitagent.composition.sources/1';
export const verifiedBundleForm: 'bitagent.composition.verified-bundle/1';
export const repositoryRoleForm: 'bitspark.repository-role/v1';
export const repositoryTargetsForm: 'bitspark.repository-targets/v1';
export const machineFactsForm: 'bitspark.machine-facts/v1';
export const machineFactValuesForm: 'bitspark.machine-fact-values/v1';
export const FORMS: Readonly<Record<string, string>>;
export function parseJson(source: string, name?: string): unknown;
export function canonicalJson(value: unknown): string;
export function validateLock(value: unknown): CompositionLock;
export function digestLock(lock: CompositionLock): Sha256;
export function createLock(input: Omit<CompositionLock, 'form' | 'digest'> & Partial<Pick<CompositionLock, 'form'>>): CompositionLock;
export function validateBundleRequest(value: unknown): BundleRequest;
/** Computes the canonical request identity used by bundle results. */
export function digestBundleRequest(request: BundleRequest): Sha256;
export function requestIdentity(request: BundleRequest): BundleRequest;
export function createBundleRequest(input: Omit<BundleRequest, 'form'> & Partial<Pick<BundleRequest, 'form'>>): BundleRequest;
export function validateBundleManifest(value: unknown): BundleManifest;
export function createBundleManifest(input: Omit<BundleManifest, 'form'> & Partial<Pick<BundleManifest, 'form'>>): BundleManifest;
export function validateBundleResult(value: unknown): BundleResult;
export function createBundleResult(input: Omit<BundleResult, 'form'> & Partial<Pick<BundleResult, 'form'>>): BundleResult;
export function validateAuditReport(value: unknown): AuditReport;
export function createAuditReport(input: Omit<AuditReport, 'form'> & Partial<Pick<AuditReport, 'form'>>): AuditReport;
export interface CompositionSources { form: 'bitagent.composition.sources/1'; lockDigest: Sha256; sources: readonly { pickId: string; root: string }[] }
export interface RepositoryRole { schema: 'bitspark.repository-role/v1'; role: string; serves: readonly string[]; uses: readonly string[] }
export interface RepositoryTargetSource { id: string; repository: string; role: string; pathVariable: string }
export interface RepositoryTargets { form: 'bitspark.repository-targets/v1'; sources: readonly RepositoryTargetSource[]; targets: Readonly<Record<string, unknown>> }
export interface MachineFacts { form: 'bitspark.machine-facts/v1'; facts: readonly { name: string; meaning: string; readAs: 'text' | 'dot-separated numeric version' }[] }
export interface VerifiedBundleContract { form: 'bitagent.composition.verified-bundle/1'; bundleId: string; bundleDigest: Sha256; lockDigest: Sha256; manifestDigest: Sha256; entrypoints: readonly BundleEntrypoint[] }
export function validateCompositionSources(value: unknown): CompositionSources;
export function validateRepositoryRole(value: unknown): RepositoryRole;
export function validateRepositoryTargets(value: unknown): RepositoryTargets;
export function targetRequirementsSatisfied(target: unknown, facts: Readonly<Record<string, string>>): boolean;
export function validateMachineFacts(value: unknown): MachineFacts;
export function validateMachineFactValues(value: unknown): MachineFactValues;
export function validateVerifiedBundle(value: unknown): VerifiedBundleContract;
export function validateBundleDeclaration(value: unknown, schema?: BundleSlotSchemaResolver, phase?: 'logical' | 'materialized'): BundleDeclaration;
export function canonicalizeBundleDeclaration(value: unknown, schema?: BundleSlotSchemaResolver, phase?: 'logical' | 'materialized'): BundleDeclaration;
export function validateKindSlotSchema(value: unknown): KindSlotSchema;
export function validateDataPackContract(value: unknown, expectedKind?: string): DataPackContract;
export function canonicalizeBundleSlots(value: unknown, kind: string, schema?: BundleSlotSchemaResolver): SlotMap<BundleDeclaration>;
export function canonicalizeBundleFacts(value: unknown): readonly BundleFact[];
export function digestBundleDeclaration(declaration: BundleDeclaration, schema?: BundleSlotSchemaResolver, phase?: 'logical' | 'materialized'): Sha256;
export function createBundleDeclaration(input: BundleDeclaration): BundleDeclaration;
export function planComposition(lock: CompositionLock): { order: string[]; layers: string[][]; picks: CompositionPick[]; profile?: string; policy: LockPolicy };
