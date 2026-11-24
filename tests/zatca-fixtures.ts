import { secp256k1 } from "@noble/curves/secp256k1.js";
import { b64, bits, ctx, int, oid, printable, seq, set, utf8, tlv as derTlv } from "../src/lib/zatca/der";
import { spki } from "../src/lib/zatca/csr";

/** A self-signed stand-in for ZATCA's CSID certificate, issued "CN=TSZEINVOICE-SubCA-1, DC=extgazt, DC=gov, DC=local". */
export function testCertificate(key: Uint8Array) {
  const rdn = (o: string, v: Uint8Array) => set(seq(oid(o), v));
  const DC = "0.9.2342.19200300.100.1.25";
  const issuer = seq(rdn(DC, utf8("local")), rdn(DC, utf8("gov")), rdn(DC, utf8("extgazt")), rdn("2.5.4.3", utf8("TSZEINVOICE-SubCA-1")));
  const subject = seq(rdn("2.5.4.6", printable("SA")), rdn("2.5.4.3", utf8("EGS1")));
  const time = (s: string) => derTlv(0x17, new TextEncoder().encode(s));
  const tbs = seq(ctx(0, int(2)), derTlv(0x02, Uint8Array.of(0x13, 0x88, 0x01)), seq(oid("1.2.840.10045.4.3.2")), issuer, seq(time("260101000000Z"), time("310101000000Z")), subject, spki(secp256k1.getPublicKey(key, false)));
  const sig = secp256k1.sign(tbs, key, { format: "der" });
  return b64(seq(tbs, seq(oid("1.2.840.10045.4.3.2")), bits(sig)));
}
