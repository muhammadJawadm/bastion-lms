import { toast } from "sonner";
import { generateCertificatePdf, ApiError, type CertificateRecord } from "@/lib/api";

/** Opens a certificate's PDF, building it first if it doesn't exist yet. */
export async function openCertificatePdf(certificate: CertificateRecord) {
  // opened during the click itself, or the browser blocks it as a popup
  const tab = window.open("", "_blank");
  try {
    const url = certificate.pdfUrl || (await generateCertificatePdf(certificate._id)).data.pdfUrl;
    if (!url) throw new Error("No file");
    if (tab) {
      tab.opener = null;
      tab.location.href = url;
    } else {
      window.location.href = url;
    }
  } catch (err) {
    tab?.close();
    toast.error(err instanceof ApiError ? err.message : "Couldn't open the certificate. Please try again.");
  }
}
