// The allowlists of the repository guards: every entry is named, specific and has its reason. An entry matches one file and one
// value (compared by SHA-256, so the allowlist itself holds nothing that looks like a secret); there are no wildcards by design.
// Adding one is a deliberate edit that a reviewer sees.

/** check:secrets: values that look like key material and are not secret. */
export const SECRET_ALLOWLIST = [
  { file: 'test/support/signing.ts', sha256: '099da475a54aacbacabde231639eed7b00b0a9359cddd2598004bd8b8ad23237', reason: 'RFC 8032 section 7.1 test vector 1 secret seed: published test data that holds nothing and signs only the relay tests (no wallet or keypair is created)' },
  { file: 'test/support/signing.ts', sha256: '80cd0406a778128b9b92931b4e89f5370c1b63657d3caf6ba051d19d60eea156', reason: 'RFC 8032 section 7.1 test vector 2 secret seed: published test data, same use' },
];
