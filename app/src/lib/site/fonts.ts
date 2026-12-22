import { IBM_Plex_Sans, Playfair_Display } from 'next/font/google';

// Served from our own address: the two families of the site, the same as the application.
export const plex = IBM_Plex_Sans({ subsets: ['latin'], weight: ['400', '500', '600', '700'], variable: '--font-plex', display: 'swap' });
export const playfair = Playfair_Display({ subsets: ['latin'], weight: ['400'], variable: '--font-playfair', display: 'swap' });

export const siteFontVariables = `${plex.variable} ${playfair.variable}`;
