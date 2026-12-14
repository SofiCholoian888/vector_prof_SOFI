import Image from "next/image";
import Link from "next/link";
import { imageSize } from "@/lib/image-sizes";
import RouteMap from "./RouteMap";
import { diagnosticBands } from "./diagnostic-bands";
import styles from "./how-it-works.module.css";

const routeArt = "/assets/vector-stories/build-your-route.webp";
const audience = [
  ["Школьникам", "Найти занятия по интересам, попробовать себя в деле и выбрать следующий шаг."],
  ["Родителям", "Обсудить с ребёнком результаты и вместе выбрать доступные варианты."],
  ["Педагогам", "Использовать результаты, которыми поделился школьник, для разговора о его интересах и возможностях."],
];

export const metadata = { title: "Как работает «Вектор»" };

export default function HowItWorksPage() {
  return (
    <main className={styles.page}>
      <Link className={styles.back} href="/">← На главную</Link>
      <header className={styles.hero}>
        <div>
          <h1>Как работает «Вектор»</h1>
          <p>«Вектор» помогает школьникам Свердловской области разобраться в своих интересах, попробовать новые занятия и найти подходящие возможности для учёбы.</p>
          <a className="pill primary" href="#route">Посмотреть свой путь ↓</a>
        </div>
        <Image src={routeArt} alt="" {...imageSize(routeArt)} sizes="(max-width: 720px) 90vw, 36vw" priority />
      </header>

      <section id="route" className={styles.section} aria-labelledby="route-title">
        <h2 id="route-title">От интересов к своему маршруту</h2>
        <RouteMap />
      </section>

      <section className={`${styles.section} ${styles.bilet}`} aria-labelledby="bilet-title">
        <h2 id="bilet-title">«Билет в будущее» и «Вектор»</h2>
        <p>Если ты уже прошёл диагностику «Билета в будущее», загрузи PDF с результатами. «Вектор» учтёт их и задаст шесть уточняющих вопросов. Затем ты сможешь исследовать занятия, профессии и образовательные возможности своего региона.</p>
        <p>Если отчёта нет, начни с диагностики в «Векторе».</p>
      </section>

      <section className={styles.section} aria-labelledby="diagnostic-title">
        <h2 id="diagnostic-title">Как устроена диагностика</h2>
        <div className={styles.cards}>
          {diagnosticBands.map(({ label, detail }) => <article key={label}><h3>{label}</h3><p>{detail}</p></article>)}
        </div>
      </section>

      <section className={styles.section} aria-labelledby="audience-title">
        <h2 id="audience-title">Кому помогает «Вектор»</h2>
        <div className={`${styles.cards} ${styles.audience}`}>
          {audience.map(([title, detail]) => <article key={title}><h3>{title}</h3><p>{detail}</p></article>)}
        </div>
      </section>

      <section className={`${styles.section} ${styles.finish}`} aria-labelledby="development-title">
        <div>
          <h2 id="development-title">Дальнейшее развитие</h2>
          <p>Команда дополняет каталог возможностей Свердловской области и проверяет качество рекомендаций.</p>
        </div>
        <Link className="pill primary" href="/#ages">Выбрать свой класс →</Link>
      </section>
    </main>
  );
}
