import { Geist, Geist_Mono } from 'next/font/google';

// One family for the whole product, on every device, and its mono companion for small labels,
// dates and codes. Both are served from our own address. The mono is not preloaded: it is never
// the first thing read. The families are named once, in --font-text and --font-code (globals.css).
const geist = Geist({ subsets: ['latin'], variable: '--font-geist', display: 'swap' });
const geistMono = Geist_Mono({ subsets: ['latin'], variable: '--font-geist-mono', display: 'swap', preload: false });

export const siteFontVariables = `${geist.variable} ${geistMono.variable}`;
