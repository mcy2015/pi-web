import { Suspense } from "react";
import type { Metadata } from "next";
import { ReviewPage } from "@/components/ReviewPage";
import { I18nProvider } from "@/hooks/useI18n";

// The diff review page as its own route, under the web password like the file
// panel (see proxy.ts's matcher). All data still goes through /api/git/* and
// /api/harness/review.
export const metadata: Metadata = {
  title: "Review · Pi Web",
  robots: { index: false, follow: false },
};

export default function ReviewRoutePage() {
  return (
    <Suspense>
      <I18nProvider>
        <ReviewPage />
      </I18nProvider>
    </Suspense>
  );
}
