/**
 * The "Photo Upload" form field control, shared by the employee fill-in screen
 * (real upload to the form-media folder) and the builder's preview (simulated:
 * the picture stays in the browser and nothing is sent).
 *
 * The answer stored for the field is the picture's URL.
 */
import { useEffect, useRef, useState } from "react";
import { Camera, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { ApiError, deleteUpload, uploadCourseFile } from "@/lib/api";

const MAX_PHOTO_BYTES = 20 * 1024 * 1024;

/** Only web addresses are ever shown as pictures or links. */
export function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value.trim());
}

interface PhotoFieldProps {
  /** The stored answer: the picture's URL, or "" when there isn't one. */
  value: string;
  onChange: (url: string) => void;
  /** Tells the form a picture is still uploading, so it can hold back Next/Submit. */
  onBusyChange?: (busy: boolean) => void;
  /** Builder preview: keep the picture local and upload nothing. */
  simulate?: boolean;
  invalid?: boolean;
}

export function PhotoField({ value, onChange, onBusyChange, simulate, invalid }: PhotoFieldProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  // the upload record behind the current picture, so removing it can clean it up
  const uploadId = useRef<string | null>(null);
  const objectUrl = useRef<string | null>(null);

  // kept in a ref so the unmount cleanup below doesn't re-run on every render
  const busyCallback = useRef(onBusyChange);
  useEffect(() => { busyCallback.current = onBusyChange; });

  useEffect(() => () => {
    if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    busyCallback.current?.(false);
  }, []);

  const setBusy = (busy: boolean) => {
    setUploading(busy);
    busyCallback.current?.(busy);
  };

  const discardCurrent = () => {
    if (objectUrl.current) { URL.revokeObjectURL(objectUrl.current); objectUrl.current = null; }
    if (uploadId.current) {
      // best effort — a leftover file is harmless
      deleteUpload(uploadId.current).catch(() => undefined);
      uploadId.current = null;
    }
  };

  const handleFile = async (file: File) => {
    if (!file.type.startsWith("image/")) {
      toast.error("Choose an image file (JPG, PNG or similar).");
      return;
    }
    if (file.size > MAX_PHOTO_BYTES) {
      toast.error("That photo is too large. Choose one under 20 MB.");
      return;
    }
    if (simulate) {
      discardCurrent();
      objectUrl.current = URL.createObjectURL(file);
      onChange(objectUrl.current);
      return;
    }
    setBusy(true);
    setProgress(0);
    try {
      const result = await uploadCourseFile(file, "form-media", setProgress);
      discardCurrent();
      uploadId.current = result.id ?? null;
      onChange(result.url);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "The photo couldn't be uploaded. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const remove = () => {
    discardCurrent();
    onChange("");
  };

  const pick = () => inputRef.current?.click();

  return (
    <div>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = ""; // allow choosing the same file again
          if (file) void handleFile(file);
        }}
      />

      {isHttpUrl(value) || value.startsWith("blob:") ? (
        <div className="flex items-start gap-3">
          <a href={value} target="_blank" rel="noreferrer" className="block shrink-0">
            <img src={value} alt="Attached photo" className="h-24 w-24 rounded-lg border border-gray-200 object-cover" />
          </a>
          <div className="flex flex-col gap-1.5 pt-1">
            <button type="button" onClick={pick} disabled={uploading} className="flex items-center gap-1.5 text-xs font-bold text-[#0047AB] hover:text-[#1E90FF] disabled:opacity-50">
              <RefreshCw size={12} />Replace photo
            </button>
            <button type="button" onClick={remove} disabled={uploading} className="flex items-center gap-1.5 text-xs font-bold text-gray-400 hover:text-red-500 disabled:opacity-50">
              <Trash2 size={12} />Remove
            </button>
            {uploading && <span className="flex items-center gap-1.5 text-[11px] text-gray-500"><Loader2 size={11} className="animate-spin" />Uploading {progress}%</span>}
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={pick}
          disabled={uploading}
          className={`w-full border-2 border-dashed rounded-lg py-6 flex flex-col items-center gap-1.5 transition-colors disabled:opacity-60 ${
            invalid ? "border-red-300 text-red-400" : "border-gray-300 text-gray-400 hover:border-[#0047AB] hover:text-[#0047AB]"
          }`}
        >
          {uploading ? <Loader2 size={18} className="animate-spin" /> : <Camera size={18} />}
          <span className="text-xs">{uploading ? `Uploading ${progress}%…` : "Attach Photo"}</span>
        </button>
      )}
    </div>
  );
}
