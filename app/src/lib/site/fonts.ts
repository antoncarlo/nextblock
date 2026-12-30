import { Inter } from 'next/font/google';

// One family for the whole product. Apple devices show their own system face, San Francisco,
// whose licence does not allow serving it from a website. Every other device gets Inter,
// served from our own address. It is not preloaded, so Apple devices do not need to download it.
// The order of the families is set once, in --font-system (globals.css).
export const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap', preload: false });

export const siteFontVariables = inter.variable;
