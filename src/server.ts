import { loadAuthConfig } from "./auth.js";
import { createApp } from "./app.js";

const auth = loadAuthConfig();
if (auth.disabled) {
  console.warn("WARNING: AUTH_DISABLED=true. Token validation is OFF. Use for local development only.");
}

const port = Number(process.env.PORT ?? 3000);
createApp(auth).listen(port, () => {
  console.log(`formula1-mcp listening on :${port} (POST /mcp, GET /health)`);
});
