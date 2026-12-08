import Image from "next/image";
import Link from "next/link";
import styles from "./how-it-works.module.css";

const sections = [
  {
    id: "route", title: "От вопросов к первым пробам", file: "8494AF00-0FA1-4E99-A9CD-3BF8214C2185.png", width: 1774, height: 887,
    lead: "Ответь на вопросы об интересах и опыте. Изучи рекомендации, выбери занятие и добавь его в маршрут. К профессиям и возможностям можно возвращаться в любом порядке.",
  },
  {
    id: "bilet", title: "«Билет в будущее» и «Вектор»", file: "269A29CE-1A2B-452F-AE51-EC3F650C6699.png", width: 1774, height: 887,
    lead: "Если у тебя есть отчёт «Билета в будущее», загрузи PDF. «Вектор» использует результаты и задаст шесть уточнений. Можно начать с анкеты, если отчёта нет.",
  },
  {
    id: "diagnostic", title: "Как устроена диагностика", file: "F3ED8D7B-2B8B-40EC-91C2-F3AB45E60FDC.png", width: 2172, height: 724,
    lead: "В 1–4 классах вопросы помогают открыть интересы через знакомые занятия. В 5 классе есть упрощённая анкета. В 6–8 классах доступны гипотезы о профессиях, а в 9–11 — подбор образовательных программ.",
  },
  {
    id: "audience", title: "Кому помогает «Вектор»", file: "30C95557-7689-46C3-A1B4-079901604B5E.png", width: 1774, height: 887,
    lead: "Школьники исследуют направления и пробуют занятия. Родители и педагоги могут обсудить с ними выбор и помочь с дальнейшими шагами.",
  },
  {
    id: "development", title: "Дальнейшее развитие", file: "1416574A-30D5-4354-A3AC-5A4740ED5DEC.png", width: 2172, height: 724,
    lead: "Команда развивает каталог возможностей Свердловской области и проверяет качество рекомендаций, чтобы у школьников было больше вариантов для практики.",
  },
];

export const metadata = { title: "Как работает «Вектор»" };

export default function HowItWorksPage() {
  return (
    <main className={styles.page}>
      <header className={styles.lead}>
        <Link className={styles.back} href="/">← Вектор</Link>
        <h1>Как работает «Вектор»</h1>
        <p>Профориентация и образовательные возможности Свердловской области</p>
      </header>
      <nav className={styles.index} aria-label="Разделы страницы">
        {sections.map(section => <a href={`#${section.id}`} key={section.id}>{section.title}</a>)}
      </nav>
      <div className={styles.sections}>
        {sections.map((section, index) => {
          const src = `/assets/howitworks/${section.file}`;
          return (
            <section id={section.id} key={section.id} className={styles.section} aria-labelledby={`${section.id}-title`}>
              <div className={styles.copy}>
                <h2 id={`${section.id}-title`}>{section.title}</h2>
                <p>{section.lead}</p>
                <a className={styles.link} href={src} target="_blank" rel="noreferrer" aria-label={`Открыть в новой вкладке: ${section.title}`}>Открыть инфографику ↗</a>
              </div>
              <Image src={src} alt={`Инфографика «${section.title}»`} width={section.width} height={section.height} sizes="(max-width: 760px) 90vw, 65vw" priority={index === 0} />
            </section>
          );
        })}
      </div>
      <Link className={`pill primary ${styles.cta}`} href="/#ages">Выбрать свой класс →</Link>
    </main>
  );
}
