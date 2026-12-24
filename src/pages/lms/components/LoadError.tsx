import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";

/**
 * Shown when data couldn't be loaded. A failed request must never look like an
 * empty list ("No training assigned", "All employees are on track").
 */
export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <Empty className="bg-white rounded-xl border border-gray-100 py-10">
      <EmptyHeader>
        <EmptyMedia variant="icon" className="bg-red-50">
          <AlertTriangle className="text-red-500" />
        </EmptyMedia>
        <EmptyTitle className="font-display uppercase text-gray-600">Couldn't load this</EmptyTitle>
        <EmptyDescription>{message}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button onClick={onRetry} className="bg-[#0047AB] hover:bg-[#1E90FF] text-white font-bold text-sm uppercase">
          Try again
        </Button>
      </EmptyContent>
    </Empty>
  );
}
