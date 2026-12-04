import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "ClipVibe AI — Viral Shorts & Live Capture",
  description: "Convierte videos largos y directos en Shorts virales con análisis multiplataforma.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="es">
      <body style={{ margin: 0, backgroundColor: "#070910", color: "#F1F5F9" }}>
        {children}
      </body>
    </html>
  );
}
