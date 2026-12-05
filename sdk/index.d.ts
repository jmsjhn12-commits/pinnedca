export type Label = "official" | "same_ticker" | "lookalike" | "unverified" | "pending" | "unknown";

export interface OfficialRef {
  address: string;
  symbol: string;
  name?: string;
  tier: 0 | 1;
  x?: string | null;
  website?: string | null;
}

export interface CheckResult {
  address: string;
  label: Label;
  text: string;
  symbol?: string;
  name?: string;
  launchpad?: string;
  launchpadName?: string;
  official?: OfficialRef | null;
  sameTicker?: number;
  lookalikes?: number;
  stockTickerOnly?: boolean;
  mixedScript?: boolean;
  bidiOverride?: boolean;
  addressLookalike?: { address: string; symbol: string };
}

export interface ResolveResult {
  query: string;
  key: string;
  official: OfficialRef | null;
  officialForSimilarTicker: OfficialRef | null;
  sameTicker: number;
  similar: number;
  others: Array<Partial<CheckResult> & { address: string; label: Label }>;
}

export type SearchResult =
  | { type: "address"; result: CheckResult }
  | { type: "symbol"; result: ResolveResult }
  | { type: "partial"; prefix: string; suffix: string; result: CheckResult[] };

export interface Client {
  baseUrl: string;
  check(address: string): Promise<CheckResult>;
  resolve(ticker: string, opts?: { limit?: number }): Promise<ResolveResult>;
  search(query: string): Promise<SearchResult>;
  tokenList(): Promise<unknown>;
  stats(): Promise<unknown>;
  isOfficial(address: string): Promise<boolean>;
}

export declare const DEFAULT_BASE: string;
export declare class PinnedCAError extends Error { status?: number; }
export declare function createClient(opts?: { baseUrl?: string; fetch?: typeof fetch; timeoutMs?: number }): Client;
export declare function check(address: string): Promise<CheckResult>;
export declare function resolve(ticker: string, opts?: { limit?: number }): Promise<ResolveResult>;
export declare function search(query: string): Promise<SearchResult>;
export declare function tokenList(): Promise<unknown>;
export declare function isOfficial(address: string): Promise<boolean>;
