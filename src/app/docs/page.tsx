import { redirect } from 'next/navigation';

// /docs is the way in: the first page is the introduction.
export default function Docs() {
  redirect('/docs/introduction');
}
