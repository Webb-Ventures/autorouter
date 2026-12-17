// The figures in the context meter, from the example `autorouter doctor` report in the README.

export const TOKENS = { all: 87524, routed: 752 } as const;
export const PER_SQUARE = 250;
export const COLS = 25;
export const SQUARES = Math.round(TOKENS.all / PER_SQUARE); // 350
export const KEPT = Math.round(TOKENS.routed / PER_SQUARE); // 3

export const formatTokens = (n: number) => n.toLocaleString("en-US");
