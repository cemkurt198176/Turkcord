# Peer mailbox library

The Windows package includes upstream CommonJS builds of libsodium.js. The files are byte-for-byte copies with a .cjs extension. Node package self-resolution directs the upstream wrapper's libsodium import to the adjacent core. The executable does not download the library.

| Local file | Source in npm package | SHA-256 |
| --- | --- | --- |
| libsodium.cjs | libsodium 0.8.4, dist/modules/libsodium.js | 9d9731995989ac2d7c73ba4fb6717e43cd2a4a4299c442b710c2d9e5065b14d1 |
| wrappers.cjs | libsodium-wrappers 0.8.4, dist/modules/libsodium-wrappers.js | d015a93315140974698318d94274ff63c6d22530d8b0e3f3770d9bfeadc7eb60 |

These builds report libsodium 1.0.22. The upstream ISC license is in LICENSE. The tarball URLs, pinned versions, and integrity digests are recorded in upstream-lock.json. [Official repository](https://github.com/jedisct1/libsodium.js)

The mailbox uses libsodium's sealed box function for recipient confidentiality and signs each addressed envelope with the existing Ed25519 endpoint identity. It uses the library's Ed25519 conversion functions to derive the Curve25519 keys. The relay can see endpoint IDs, size, timing, delivery identifiers and expiry. A compromise of a recipient's persistent identity can expose previously retained ciphertext. [Sealed boxes](https://doc.libsodium.org/public-key_cryptography/sealed_boxes) · [Ed25519 conversion](https://doc.libsodium.org/advanced/ed25519-curve25519)
