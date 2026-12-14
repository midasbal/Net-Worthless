// The candidate pairings (all SIL Open Font License), downloaded at build time by next/font and served from our own origin, so the
// page asks nothing of a third party. Imported by /design-lab only; nothing is preloaded, so a face is fetched when first used.
import { Archivo, Chivo_Mono, Familjen_Grotesk, Fragment_Mono, Gloock, Hanken_Grotesk, IBM_Plex_Mono, IBM_Plex_Sans, Instrument_Serif, Martian_Mono, Newsreader, Schibsted_Grotesk, Spline_Sans_Mono } from 'next/font/google';

const schibsted = Schibsted_Grotesk({ subsets: ['latin'], preload: false, display: 'swap', variable: '--f-schibsted' });
const martian = Martian_Mono({ subsets: ['latin'], preload: false, display: 'swap', variable: '--f-martian', axes: ['wdth'] });
const instrument = Instrument_Serif({ subsets: ['latin'], preload: false, display: 'swap', variable: '--f-instrument', weight: '400', style: ['italic'] });
const newsreader = Newsreader({ subsets: ['latin'], preload: false, display: 'swap', variable: '--f-newsreader', style: ['normal', 'italic'], axes: ['opsz'] });
const plexSans = IBM_Plex_Sans({ subsets: ['latin'], preload: false, display: 'swap', variable: '--f-plex-sans', weight: ['400', '500', '600'] });
const plexMono = IBM_Plex_Mono({ subsets: ['latin'], preload: false, display: 'swap', variable: '--f-plex-mono', weight: ['400', '500'] });
const archivo = Archivo({ subsets: ['latin'], preload: false, display: 'swap', variable: '--f-archivo', axes: ['wdth'] });
const chivoMono = Chivo_Mono({ subsets: ['latin'], preload: false, display: 'swap', variable: '--f-chivo-mono' });
const gloock = Gloock({ subsets: ['latin'], preload: false, display: 'swap', variable: '--f-gloock', weight: '400' });
const hanken = Hanken_Grotesk({ subsets: ['latin'], preload: false, display: 'swap', variable: '--f-hanken' });
const fragment = Fragment_Mono({ subsets: ['latin'], preload: false, display: 'swap', variable: '--f-fragment', weight: '400' });
const familjen = Familjen_Grotesk({ subsets: ['latin'], preload: false, display: 'swap', variable: '--f-familjen' });
const splineMono = Spline_Sans_Mono({ subsets: ['latin'], preload: false, display: 'swap', variable: '--f-spline-mono' });

/** The class that defines every pairing's variable on the page. */
export const fontVariables = [schibsted, martian, instrument, newsreader, plexSans, plexMono, archivo, chivoMono, gloock, hanken, fragment, familjen, splineMono].map((f) => f.variable).join(' ');
