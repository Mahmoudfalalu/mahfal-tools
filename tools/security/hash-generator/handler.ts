import { createHash } from "node:crypto";

type HashInput = {
  data: string;
  algorithm?: "sha256" | "sha512" | "sha1" | "md5";
};

export function handleHashGenerator(raw: unknown) {
  const input = raw as HashInput;
  const algorithm = input.algorithm ?? "sha256";

  const hash = createHash(algorithm)
    .update(input.data, "utf8")
    .digest("hex");

  return {
    algorithm,
    hash,
    bytes: Buffer.byteLength(input.data, "utf8")
  };
}
