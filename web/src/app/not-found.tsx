import Link from "next/link";
import { Compass } from "lucide-react";
import { EmptyState } from "@/components/ui/Feedback";

export default function NotFound() {
  return (
    <div className="card mt-6">
      <EmptyState
        icon={<Compass className="h-5 w-5" />}
        title="Page not found"
        body="This page does not exist. The runs and experiments are still where you left them."
        action={
          <Link href="/" className="text-sm font-medium text-fg underline underline-offset-2">
            Back to Live
          </Link>
        }
      />
    </div>
  );
}
