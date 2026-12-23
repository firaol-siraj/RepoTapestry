export interface LogoutHandlerDependencies {
  getCurrentSessionToken(request: Request): Promise<string | null>;
  callBetterAuthSignOut(request: Request): Promise<Response>;
  hasSessionToken(token: string): Promise<boolean>;
}

const FAILURE_MESSAGE = "Sign out could not be confirmed. Please try again.";

function failureResponse(): Response {
  return Response.json({ message: FAILURE_MESSAGE }, { status: 503 });
}

/**
 * Wraps Better Auth's sign-out endpoint and confirms stateful session deletion
 * before its success response and cookie-clearing headers reach the browser.
 */
export function createConfirmedLogoutHandler(dependencies: LogoutHandlerDependencies) {
  return async function handleLogout(request: Request): Promise<Response> {
    let token: string | null;
    try {
      token = await dependencies.getCurrentSessionToken(request);
    } catch {
      return failureResponse();
    }

    let response: Response;
    try {
      response = await dependencies.callBetterAuthSignOut(request);
    } catch {
      return failureResponse();
    }
    if (!response.ok) return failureResponse();

    if (token) {
      try {
        if (await dependencies.hasSessionToken(token)) return failureResponse();
      } catch {
        return failureResponse();
      }
    }

    return response;
  };
}
