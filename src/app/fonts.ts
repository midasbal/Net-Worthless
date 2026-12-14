// The site's two faces, downloaded at build time and served from this origin (the CSP allows no other).
import { Familjen_Grotesk, Spline_Sans_Mono } from 'next/font/google';

const sans = Familjen_Grotesk({ subsets: ['latin'], display: 'swap', variable: '--font-sans' });
const mono = Spline_Sans_Mono({ subsets: ['latin'], display: 'swap', variable: '--font-mono' });

export const siteFonts = `${sans.variable} ${mono.variable}`;
