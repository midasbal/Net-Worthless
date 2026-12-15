import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { docPath, isDocSlug, pageTitle } from '@core/copy/docs';
import { DocPage } from '@ui/docs/DocPage';
import { DOCS } from '@ui/docs/pages';

interface Props {
  readonly params: Promise<{ readonly slug: string }>;
}

const find = (slug: string) => (isDocSlug(slug) ? DOCS.find((page) => page.slug === slug) : undefined);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const page = find((await params).slug);
  if (!page) return {};
  const title = pageTitle(page.title);
  return {
    title,
    description: page.summary,
    alternates: { canonical: docPath(page.slug) },
    openGraph: { type: 'article', siteName: 'Net Worthless', title, description: page.summary, url: docPath(page.slug), images: '/opengraph-image' },
    twitter: { card: 'summary_large_image', title, description: page.summary, images: '/opengraph-image' },
  };
}

export default async function Page({ params }: Props) {
  const page = find((await params).slug);
  if (!page) notFound();
  return <DocPage page={page} pages={DOCS} />;
}
