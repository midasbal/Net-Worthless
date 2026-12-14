import type { MetadataRoute } from 'next';

/** Crawlers may read the site, not the temporary design preview. */
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: '*', allow: '/', disallow: '/design-lab' } };
}
