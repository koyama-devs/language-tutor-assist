/**
 * Next.js instrumentation — runs once when the Node server starts.
 * Some Windows AV/proxy setups break Node TLS trust (UNABLE_TO_VERIFY_LEAF_SIGNATURE).
 */
export async function register() {
  if (process.env.ALLOW_INSECURE_TLS === "1") {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  }
}
