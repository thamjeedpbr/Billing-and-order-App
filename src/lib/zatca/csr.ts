import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bits, b64, ctx, int, oid, parse, pem, printable, seq, set, unb64, utf8, octets, oidString, type Node } from "./der";

/**
 * ZATCA Phase 2 — the EGS unit's key and CSR, and reading the CSID certificate (docs/modules/tax-and-invoice-templates.md
 * §ZATCA). Keys are secp256k1 (ZATCA's curve; WebCrypto has none, so @noble/curves). The CSR carries ZATCA's
 * certificate-template extension (1.3.6.1.4.1.311.20.2) for the environment and a subjectAltName directory name with the
 * EGS serial (SN), the VAT number (UID), the invoice types it issues (title, "1100" = standard + simplified), the
 * branch address and the industry.
 */
export type ZatcaEnv = "sandbox" | "simulation" | "production";

/** Certificate template name per environment, as in ZATCA's CSR configuration. */
export const CERT_TEMPLATE: Record<ZatcaEnv, string> = { sandbox: "TSTZATCA-Code-Signing", simulation: "PREZATCA-Code-Signing", production: "ZATCA-Code-Signing" };

export type EgsInfo = {
  /** Common name: the device / solution name, e.g. "POS-Riyadh-1". */
  commonName: string;
  /** "1-<solution>|2-<model / version>|3-<device serial>" */
  serialNumber: string;
  /** Branch name, or the 10-digit TIN for a VAT group member. */
  orgUnit: string;
  /** Taxpayer's legal name. */
  org: string;
  vatNumber: string;
  /** "1100" standard + simplified, "1000" standard only, "0100" simplified only. */
  invoiceTypes: string;
  address: string;
  industry: string;
};

const OID = { C: "2.5.4.6", OU: "2.5.4.11", O: "2.5.4.10", CN: "2.5.4.3", SN: "2.5.4.4", UID: "0.9.2342.19200300.100.1.1", title: "2.5.4.12", registeredAddress: "2.5.4.26", businessCategory: "2.5.4.15" };
const rdn = (o: string, v: ReturnType<typeof utf8>) => set(seq(oid(o), v));

export const newPrivateKey = () => secp256k1.utils.randomSecretKey();
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (h: string) => Uint8Array.from(h.match(/../g)!.map((x) => parseInt(x, 16)));
export const keyToHex = hex;
export const keyFromHex = unhex;

/** SubjectPublicKeyInfo of a secp256k1 public key (uncompressed point). */
export function spki(publicKey: Uint8Array) {
  return seq(seq(oid("1.2.840.10045.2.1"), oid("1.3.132.0.10")), bits(publicKey));
}

/** The PEM CSR, and the value ZATCA's /compliance call takes (base64 of the PEM text). */
export function buildCsr(privateKey: Uint8Array, egs: EgsInfo, env: ZatcaEnv): { pem: string; forApi: string } {
  const subject = seq(rdn(OID.C, printable("SA")), rdn(OID.OU, utf8(egs.orgUnit)), rdn(OID.O, utf8(egs.org)), rdn(OID.CN, utf8(egs.commonName)));
  const dirName = seq(rdn(OID.SN, utf8(egs.serialNumber)), rdn(OID.UID, utf8(egs.vatNumber)), rdn(OID.title, utf8(egs.invoiceTypes)), rdn(OID.registeredAddress, utf8(egs.address)), rdn(OID.businessCategory, utf8(egs.industry)));
  const extensions = seq(
    seq(oid("1.3.6.1.4.1.311.20.2"), octets(printable(CERT_TEMPLATE[env]))),
    seq(oid("2.5.29.17"), octets(seq(ctx(4, dirName)))),
  );
  const attributes = ctx(0, seq(oid("1.2.840.113549.1.9.14"), set(extensions)));
  const info = seq(int(0), subject, spki(secp256k1.getPublicKey(privateKey, false)), attributes);
  const sig = secp256k1.sign(info, privateKey, { format: "der" }); // ecdsa-with-SHA256: sha256 of the request info
  const csr = seq(info, seq(oid("1.2.840.10045.4.3.2")), bits(sig));
  const text = pem("CERTIFICATE REQUEST", csr);
  return { pem: text, forApi: btoa(text) };
}

const SHORT: Record<string, string> = { "2.5.4.3": "CN", "0.9.2342.19200300.100.1.25": "DC", "2.5.4.10": "O", "2.5.4.11": "OU", "2.5.4.6": "C", "2.5.4.7": "L", "2.5.4.8": "ST", "1.2.840.113549.1.9.1": "E", "2.5.4.5": "SERIALNUMBER" };

function nameString(n: Node): string {
  // printed like ZATCA's samples: the RDNs last-to-first, "CN=…, DC=…, DC=…"
  return n.children.map((rdnSet) => {
    const [o, v] = rdnSet.children[0]!.children;
    return `${SHORT[oidString(o!.body)] ?? oidString(o!.body)}=${new TextDecoder().decode(v!.body)}`;
  }).reverse().join(", ");
}

export type CertInfo = {
  /** The certificate as base64 DER — what goes in ds:X509Certificate. */
  base64: string;
  serialNumber: string;
  issuer: string;
  /** SPKI DER of the certificate's public key (QR tag 8). */
  publicKey: Uint8Array;
  /** The CA's signature over the certificate (QR tag 9). */
  signature: Uint8Array;
  notAfter: Date | null;
};

/** ZATCA's binarySecurityToken is base64 of the base64 certificate; either form is accepted here. */
export function readCertificate(tokenOrBase64: string): CertInfo {
  let base64 = tokenOrBase64.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const once = atob(base64);
  if (/^MII/.test(once)) base64 = once; // it was the binarySecurityToken
  const der = unb64(base64);
  const [cert] = parse(der);
  const [tbs, , sigValue] = cert!.children;
  const t = tbs!.children;
  const off = t[0]!.tag === 0xa0 ? 1 : 0; // [0] version
  const serial = t[off]!.body.reduce((n, b) => n * BigInt(256) + BigInt(b), BigInt(0));
  const issuer = nameString(t[off + 2]!);
  const validity = t[off + 3]!.children;
  const pk = t[off + 5]!;
  const na = validity[1] ? new TextDecoder().decode(validity[1].body) : null;
  const notAfter = na ? new Date(na.length === 13 ? `20${na.slice(0, 2)}-${na.slice(2, 4)}-${na.slice(4, 6)}T${na.slice(6, 8)}:${na.slice(8, 10)}:${na.slice(10, 12)}Z` : `${na.slice(0, 4)}-${na.slice(4, 6)}-${na.slice(6, 8)}T${na.slice(8, 10)}:${na.slice(10, 12)}:${na.slice(12, 14)}Z`) : null;
  return { base64, serialNumber: serial.toString(), issuer, publicKey: pk.raw.slice(), signature: sigValue!.body.slice(1), notAfter };
}

/** ECDSA-SHA256 (DER, base64) of the bytes — the invoice signature is over the invoice hash's raw bytes. */
export function signBytes(bytes: Uint8Array, privateKey: Uint8Array): string {
  return b64(secp256k1.sign(bytes, privateKey, { format: "der" }));
}

export function verifyBytes(signatureB64: string, bytes: Uint8Array, publicKey: Uint8Array): boolean {
  return secp256k1.verify(unb64(signatureB64), bytes, publicKey, { format: "der" });
}

export const sha256Bytes = (b: Uint8Array) => sha256(b);
