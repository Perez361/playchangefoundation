import type { Metadata } from 'next'
import UploadForm from '@/components/UploadForm'

// A private address handed out by the foundation. It must stay out of search
// results, and the referrer policy keeps the token from leaking to any site
// linked from the footer.
export const metadata: Metadata = {
  title: 'Share your photos and videos | PlayChange Foundation',
  description: 'Send photos and videos to PlayChange Foundation.',
  robots: { index: false, follow: false, googleBot: { index: false, follow: false } },
  referrer: 'no-referrer',
  alternates: { canonical: null },
}

export default async function UploadPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  return (
    <div className="mx-auto min-h-[70vh] max-w-xl px-4 pb-16 pt-28">
      <UploadForm token={token} />
    </div>
  )
}
