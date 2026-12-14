import type { MetadataRoute } from 'next';

/** Crawlers may read the whole site. */
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: '*', allow: '/' } };
}
