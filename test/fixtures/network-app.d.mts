export const PRODUCTS_URL: string;
export const MARKET_URL: string;
export interface NetworkAnswer { url: string; method: string; from: 'server' | 'test'; status?: number; error?: string; type?: string | null; body?: string; ms: number }
export function createNetworkApp(o?: { attachError?: () => string | null }): {
  answers: NetworkAnswer[];
  bridge: unknown;
  request(url: string, method?: string): Promise<NetworkAnswer>;
  closed(): void;
};
