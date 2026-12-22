/**
 * @tayzu/auth: Better Auth instance, schema and context resolver.
 */
export {
  createAuth,
  emitSessionRevoked,
  hashPasswordNfc,
  type SessionRevocationReason,
  type AuthInstance,
  type CreateAuthOptions,
  type MembershipAddedIntent,
  type UserSyncChange,
  type UserSyncPort,
} from './auth.js';
export type { SsoLinkShedPort } from './identity/ports.js';
export {
  createAllowlistEmailSender,
  isRecipientDomainAllowed,
} from './identity/email/email-allowlist.js';
export { createNonSendingEmailSender } from './identity/email/non-sending-sender.js';
export {
  createRecordingEmailSender,
  EmailProviderError,
  validateRecipient,
  type EmailSender,
  type EmailTemplate,
} from './identity/email/sender.js';
export {
  createSmtpEmailSender,
  parseSmtpEmailConfig,
  type SmtpEmailConfig,
} from './identity/email/smtp-email-sender.js';
export {
  createAzureCommunicationEmailSender,
  parseAzureEmailConfig,
  type AcsCredential,
} from './identity/email/azure-communication-email.js';
export { validatePassword, type PasswordValidation } from './identity/password-policy.js';
export { isPasswordCompromised } from 'better-auth/plugins';
export { nextStatus, type StatusEvent, type UserStatus } from './identity/user-status.js';
export {
  createContextResolver,
  type ContextResolver,
  type ContextResolverOptions,
  type ResolvedActor,
  type ResolvedContext,
} from './context-resolver.js';
export {
  createSessionStateResolver,
  type SessionGate,
  type SessionRole,
  type SessionState,
  type SessionStateResolver,
} from './session-state.js';
export * as authSchema from './persistence/schema.js';
export { AuthContextError, AuthRateLimitedError, AuthStepUpError } from './errors.js';
export {
  exchangeMachineToken,
  type ExchangeMachineTokenParams,
  type ExchangeMachineTokenPorts,
  type ExchangedMachineToken,
} from './token-exchange.js';
export { createServiceAccountLookup } from './service-account-lookup.js';
export { createTenantDeletionLookup, type TenantDeletionLookup } from './tenant-deletion-lookup.js';
export {
  createEnrolledStepUpCheck,
  createStepUpGuard,
  type AssertStepUpParams,
  type StepUpGuard,
  type StepUpGuardOptions,
} from './step-up.js';
export { ALLOWED_AUTH_ROUTES, AUTH_BASE_PATH, isAllowedAuthPath } from './http/allowed-routes.js';
export { toCerbosRole } from './context-resolver.js';
export { isIdle } from './session-idle.js';
export { wouldLeaveNoSignInMethod } from './sign-in-methods.js';
export { emitAccountLinkEvent, type AccountLinkActor } from './account-link-telemetry.js';
export {
  emitReauthorizationFailed,
  emitStepUpSucceeded,
  type ReauthorizationFailureReason,
  type StepUpMethod,
} from './step-up-telemetry.js';
export { emitInternalError } from './internal-error-telemetry.js';
export {
  verifyReauthorizationIdToken,
  type IdTokenNonceExpectation,
} from './sso/reauthorization.js';
export {
  createLogoutKeyCache,
  verifyLogoutToken,
  type LogoutKeyCache,
  type LogoutTokenExpectation,
  type VerifiedLogoutToken,
} from './sso/backchannel-logout.js';
export {
  withBackchannelLogoutTelemetry,
  type BackchannelLogoutOutcome,
} from './backchannel-logout-telemetry.js';
export {
  emitRateLimited,
  type BucketKeyKind,
  type RateLimitScope,
} from './rate-limit/pre-auth-rate-limit.js';
export {
  RATE_LIMIT_PRUNE_AGE_SECONDS,
  withRateLimitPruneTelemetry,
  type RateLimitPruneOutcome,
} from './rate-limit/prune.js';
export {
  createBucketStoreAdapter,
  createRateLimitBucketStore,
  type RateLimitBucketStore,
  type RateLimitBucketStoreOptions,
} from './rate-limit/bucket-store.js';
export {
  emitIdentityEvent,
  recordIdentityMetric,
  withIdentitySpan,
  type IdentityAttributes,
  type IdentitySpanHandle,
  type IdentitySeverity,
} from './telemetry/identity-telemetry.js';
export {
  IDENTITY_LOG_EVENTS,
  IDENTITY_METRICS,
  IDENTITY_SPANS,
} from './telemetry/identity-contract.js';
export {
  bootstrapAdmin,
  type BootstrapAdminOptions,
  type BootstrapAdminParams,
  type BootstrapAdminResult,
} from './bootstrap-admin.js';
export {
  digestInvitationToken,
  generateInvitationToken,
  verifyInvitationToken,
} from './identity/invitation-token.js';
export {
  clearMfaReenrolMarker,
  hasMfaReenrolMarker,
  MFA_REENROL_MARKER_VALUE,
  mfaReenrolMarkerIdentifier,
} from './identity/mfa-reenrol-marker.js';
export {
  generateTemporaryPassword,
  MARKER_EXPIRES_AT_SENTINEL,
  hasActiveTemporaryPasswordMarker,
  hasExpiredTemporaryPasswordMarker,
  writeTemporaryPasswordMarker,
} from './identity/temporary-password.js';
export { digestResetToken, generateResetToken, verifyResetToken } from './identity/reset-token.js';
export {
  formatResetTokenValue,
  parseResetTokenValue,
  type ResetTokenValue,
} from './identity/reset-token-value.js';
export {
  verifyResetFactor,
  type ResetFactorInput,
  type ResetFactorResult,
} from './identity/reset-factor.js';
