import { SCOPES } from "./oauth-rules";
import { resourceUrl } from "./url";

/** RFC 9728 — the protected resource (/mcp) and who signs people in for it. */
export const protectedResourceMetadata = (base: string) => ({
  resource: resourceUrl(base),
  authorization_servers: [base],
  bearer_methods_supported: ["header"],
  scopes_supported: [...SCOPES],
  resource_name: "Billing & Order",
  resource_documentation: `${base}/settings/ai`,
});

/** RFC 8414 — the authorization server. Issuer = the exact public address (APP_URL). */
export const authorizationServerMetadata = (base: string) => ({
  issuer: base,
  authorization_endpoint: `${base}/oauth/authorize`,
  token_endpoint: `${base}/oauth/token`,
  registration_endpoint: `${base}/oauth/register`,
  revocation_endpoint: `${base}/oauth/revoke`,
  response_types_supported: ["code"],
  response_modes_supported: ["query"],
  grant_types_supported: ["authorization_code", "refresh_token"],
  code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
  revocation_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
  scopes_supported: [...SCOPES],
  authorization_response_iss_parameter_supported: true,
  service_documentation: `${base}/settings/ai`,
});
