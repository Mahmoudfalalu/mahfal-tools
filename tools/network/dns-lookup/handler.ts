import {
  resolve4,
  resolve6,
  resolveMx,
  resolveNs,
  resolveTxt,
  resolveCname,
  resolveSoa
} from "node:dns/promises";

type RecordType = "A" | "AAAA" | "MX" | "NS" | "TXT" | "CNAME" | "SOA";

type Input = {
  domain: string;
  records?: RecordType[];
};

const resolvers: Record<RecordType, (domain: string) => Promise<unknown>> = {
  A: resolve4,
  AAAA: resolve6,
  MX: resolveMx,
  NS: resolveNs,
  TXT: resolveTxt,
  CNAME: resolveCname,
  SOA: resolveSoa
};

function isValidDomain(domain: string): boolean {
  const value = domain.trim().replace(/\.$/, "");

  if (!value || value.length > 253 || value.includes("://") || value.includes("/")) {
    return false;
  }

  return value.split(".").every(
    label =>
      label.length >= 1 &&
      label.length <= 63 &&
      /^[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?$/.test(label)
  );
}

export async function handleDnsLookup(raw: unknown) {
  const input = raw as Input;
  const domain = input.domain.trim().replace(/\.$/, "").toLowerCase();

  if (!isValidDomain(domain)) {
    throw new Error("Invalid domain name.");
  }

  const requested = input.records ?? ["A", "AAAA", "MX", "NS", "TXT"];
  const records: Record<string, unknown> = {};
  const errors: Record<string, string> = {};

  await Promise.all(
    requested.map(async type => {
      try {
        records[type] = await resolvers[type](domain);
      } catch (error) {
        errors[type] =
          error instanceof Error ? error.message : "DNS lookup failed.";
      }
    })
  );

  return { domain, records, errors };
}
