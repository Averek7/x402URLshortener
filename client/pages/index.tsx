import { Geist, Geist_Mono } from "next/font/google";
import Head from "next/head";

import ShortenForm from "../components/ShortenForm";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export default function Home() {
  return (
    <>
      <Head>
        <title>x402 URL Shortener</title>
        <meta
          name="description"
          content="Production-ready x402 powered URL shortener on Base Sepolia."
        />
      </Head>
      <main className={`${geistSans.variable} ${geistMono.variable} app-shell`}>
        <ShortenForm />
      </main>
    </>
  );
}
