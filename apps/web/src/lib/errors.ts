import { ApiError } from "./api";

/** Map API error codes to human-friendly, PHI-free messages. */
export function describeApiError(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case "invalid_credentials":
        return "Invalid email or password.";
      case "registration_disabled":
        return "Public registration is disabled. Ask an administrator for an invite.";
      case "email_taken":
        return "That email is already registered.";
      case "validation_error":
        return "Please check the highlighted fields and try again.";
      case "invalid_date_range":
        return "The start date must be on or before the due date.";
      case "session_expired":
        return "Your session expired due to inactivity. Please sign in again.";
      case "local_login_disabled":
        return "Local sign-in is disabled. Please use single sign-on.";
      case "sso_not_configured":
        return "Single sign-on is not configured on this deployment.";
      case "unauthenticated":
        return "Please sign in to continue.";
      default:
        return "Something went wrong. Please try again.";
    }
  }
  return "Network error. Please try again.";
}
