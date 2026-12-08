import Image from "next/image";
import Link from "next/link";
import { imageSize } from "@/lib/image-sizes";

const art = "/assets/mascots/leshii/leshii_recover.webp";

export default function NotFound() {
  return (
    <main className="workspace">
      <section className="vector-analysis-screen" aria-labelledby="missing-title">
        <div className="work-card">
          <h1 id="missing-title">Страница не найдена</h1>
          <p>Вернись на главную, чтобы продолжить исследование или начать диагностику.</p>
          <Link className="pill primary" href="/">На главную</Link>
        </div>
        <Image className="vector-analysis-art" src={art} alt="" {...imageSize(art)} sizes="(max-width: 700px) 150px, 300px" />
      </section>
    </main>
  );
}
