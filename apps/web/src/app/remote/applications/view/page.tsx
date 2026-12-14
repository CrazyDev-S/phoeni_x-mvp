"use client";

import { useRouter } from "next/navigation";

import { RecordPage } from "@/components/record-page";
import { ApplicationDetailView } from "@/components/remote/applications/application-detail";

export default function ApplicationDetailPage() {
  const router = useRouter();

  return (
    <RecordPage>
      {(id) => (
        <ApplicationDetailView
          id={id}
          layout="page"
          onDeleted={() => router.push("/remote/applications")}
        />
      )}
    </RecordPage>
  );
}
