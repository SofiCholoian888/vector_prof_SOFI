import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import { imageSize } from "@/lib/image-sizes";
import VectorLogo from "../VectorLogo";
import { demoHref, evidence, questions, sections } from "./content";
import styles from "./about.module.css";

const routeArt = "/assets/vector-stories/build-your-route.webp";

export const metadata = {
  title: "О проекте «Вектор»",
  description: "Путь школьника, архитектура, каталог и результаты испытаний регионального навигатора «Вектор».",
};

function Section({ id, lead, children }: { id: keyof typeof sections; lead: string; children: ReactNode }) {
  return (
    <section className={styles.section} id={id} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{sections[id]}</h2>
      <p className={styles.lead}>{lead}</p>
      {children}
    </section>
  );
}

function Flow({ caption, steps }: { caption: string; steps: readonly (readonly [string, string])[] }) {
  return (
    <figure className={styles.diagram}>
      <figcaption>{caption}</figcaption>
      <ol className={styles.flow} role="list">
        {steps.map(([label, description]) => (
          <li key={label}>
            <strong>{label}</strong>
            <span>{description}</span>
          </li>
        ))}
      </ol>
    </figure>
  );
}

function Detail({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className={styles.detail}>
      <summary>{title}</summary>
      <div className={styles.detailBody}>{children}</div>
    </details>
  );
}

export default function AboutPage() {
  return (
    <>
      <a className="skip-to-main" href="#project-content">К основному содержанию</a>
      <header className="topbar">
        <div className={`nav-inner ${styles.header}`}>
          <Link className="brand" href="/" aria-label="Вектор — на главную"><VectorLogo /></Link>
          <nav className={styles.headerLinks} aria-label="Основная навигация">
            <Link href="/how-it-works">Как это работает</Link>
            <Link href="/about" aria-current="page">О проекте</Link>
          </nav>
        </div>
      </header>

      <main id="project-content" className={styles.page} tabIndex={-1}>
        <header className={styles.hero}>
          <div className={styles.heroCopy}>
            <p className={styles.region}>Профориентация в Свердловской области</p>
            <h1>О проекте «Вектор»</h1>
            <p className={styles.heroLead}>От интересов школьника к пробам, занятиям и собственному образовательному маршруту.</p>
            <div className={styles.actions}>
              <Link className="pill primary" href={demoHref}>Посмотреть пример</Link>
              <a className={styles.textLink} href="#architecture">К архитектуре <span aria-hidden="true">↓</span></a>
            </div>
          </div>
          <Image
            src={routeArt}
            className={styles.heroImage}
            alt=""
            {...imageSize(routeArt)}
            sizes="(max-width: 760px) 85vw, 43vw"
            priority
          />
        </header>

        <div className={styles.layout}>
          <aside className={styles.contents}>
            <nav aria-label="Разделы страницы">
              <h2>Содержание</h2>
              <ul role="list">
                {Object.entries(sections).map(([id, title]) => (
                  <li key={id}><a href={`#${id}`}>{title}</a></li>
                ))}
              </ul>
            </nav>
          </aside>

          <div className={styles.sections}>
            <Section id="purpose" lead="Школьник может связать результаты диагностики с тем, что уже можно попробовать в его регионе.">
              <Flow caption="Как появляется следующий шаг" steps={[
                ["Интересы", "Что нравится и хочется попробовать"],
                ["Диагностика", "Анкета или ранее полученный результат"],
                ["Рекомендации", "Занятия и направления по возрасту"],
                ["Возможности", "Пробы, кружки и программы из каталога"],
                ["Маршрут", "Выбранные действия и отметки о прогрессе"],
              ]} />
              <p>Педагог или родитель может обсудить конкретный шаг, если школьник поделится результатами. Выбор занятий остаётся за школьником.</p>
              <Detail title="Что получает заказчик">
                <p>Региональный каталог работает внутри пользовательского сценария. Школьник открывает связанную пробу или программу прямо из рекомендации, может сохранить её и вернуться к плану позже. Актуальность набора следует уточнять у организатора.</p>
              </Detail>
            </Section>

            <Section id="user-journey" lead="Можно начать с собственной анкеты, готового профиля или результатов «Билета в будущее».">
              <figure className={styles.diagram}>
                <figcaption>Точка входа и сценарий по классу</figcaption>
                <ul role="list" aria-label="Точки входа" className={`${styles.network} ${styles.branches}`}>
                  <li><strong>Своя диагностика</strong><span>Анкета по возрасту</span></li>
                  <li><strong>Демопрофиль</strong><span>Готовая анкета одного из 15 синтетических профилей</span></li>
                  <li><strong>«Билет в будущее»</strong><span>PDF для 6–11 классов. Класс можно уточнить</span></li>
                </ul>
                <p className={styles.branchConnector}><span aria-hidden="true">↓</span> Уточнение интересов и подбор по возрасту <span aria-hidden="true">↓</span></p>
                <ul role="list" aria-label="Развилки рекомендаций по классам" className={`${styles.network} ${styles.branches}`}>
                  <li><strong>1–5 классы</strong><span>Интересы и первые занятия</span></li>
                  <li><strong>6–8 классы</strong><span>Профессии, пробы и кружки</span></li>
                  <li><strong>9–11 классы</strong><span>Профессии, пробы и программы обучения</span></li>
                </ul>
              </figure>
              <Flow caption="Что школьник делает с рекомендацией" steps={[
                ["Исследует", "Открывает занятие или профессию"],
                ["Выбирает", "Смотрит пробу, кружок или программу"],
                ["Сохраняет", "Добавляет возможность в маршрут"],
                ["Отмечает прогресс", "Возвращается к плану и отмечает выполненное"],
                ["Получает PDF", "Скачивает отчёт о профессиональном маршруте из аккаунта"],
              ]} />
              <p className={styles.callout}>В старших сценариях можно вернуться к гипотезам из карточки профессии, а из пробы — к профессии. Сохранённые возможности остаются в маршруте.</p>
              <div className={styles.actions}>
                <Link className="pill primary" href={demoHref}>Открыть демопрофили</Link>
                <Link className={styles.textLink} href="/how-it-works">Как работает «Вектор» для школьника</Link>
              </div>
              <Detail title="Что меняется с классом">
                <dl className={styles.definitionGrid}>
                  <div><dt>1–4 классы</dt><dd>Анкета с иллюстрациями, интересы, кружки и идеи для первых проб.</dd></div>
                  <div><dt>5 класс</dt><dd>Короткая анкета, занятия и направления для знакомства.</dd></div>
                  <div><dt>6–8 классы</dt><dd>Профессиональные гипотезы, пробы и кружки.</dd></div>
                  <div><dt>9–11 классы</dt><dd>Профессии и пробы дополняются программами колледжей и вузов.</dd></div>
                </dl>
                <p><a href={evidence.diagnostics}>Возрастные анкеты</a> · <a href={evidence.ages}>Правила показа возможностей</a></p>
              </Detail>
            </Section>

            <Section id="architecture" lead="Интерфейс ведёт пользователя по шагам, API сохраняет состояние, а отдельный Worker обрабатывает задачи генерации.">
              <Flow caption="Основной путь запроса" steps={[
                ["Браузер", "Ответы, выбор возможностей и просмотр результата"],
                ["Frontend · Next.js", "Экраны маршрута и запросы к API"],
                ["Backend · API", "Проверка доступа, запись данных и статус задачи"],
              ]} />
              <figure className={styles.diagram}>
                <figcaption>Хранилище и зависимости</figcaption>
                <ul role="list" className={styles.network}>
                  <li><strong>Backend ↔ PostgreSQL</strong><span>Читает и сохраняет диагностики, рекомендации, задания очереди и маршрут.</span></li>
                  <li><strong>Worker ↔ PostgreSQL</strong><span>Забирает задачу из очереди, отслеживает её состояние и сохраняет результат.</span></li>
                  <li><strong>Worker → каталог, RAG и AI Gateway</strong><span>Находит кандидатов в каталоге и обращается к шлюзу для эмбеддингов и генерации в доступном режиме.</span></li>
                  <li><strong>Backend → OOD</strong><span>Запрашивает оценку темы вопроса мастерской в настроенном режиме классификатора.</span></li>
                  <li><strong>Backend → SMTP</strong><span>Отправляет коды подтверждения и PDF-отчёты.</span></li>
                </ul>
              </figure>
              <Detail title="Почему архитектура устроена так">
                <dl className={styles.definitionGrid}>
                  <div><dt>Отдельный Worker</dt><dd>Интерфейс может сразу показать, что запрос принят. Для работы очереди нужен доступный процесс Worker.</dd></div>
                  <div><dt>Очередь в PostgreSQL</dt><dd>Статус переживает обновление страницы и перезапуск процесса. База участвует в каждой постановке и выдаче задачи, поэтому её доступность критична.</dd></div>
                  <div><dt>Версионированный каталог</dt><dd>Профессии и возможности имеют устойчивые связи. Новые записи и изменения ссылок проходят отдельную сверку перед публикацией.</dd></div>
                  <div><dt>Восстановление по идентификатору задачи</dt><dd>Интерфейс может прочитать статус уже принятой генерации. Для доступа к результату необходимо подтвердить владение сессией.</dd></div>
                </dl>
                <p><a href={evidence.architecture}>Состав сервисов в конфигурации кандидата</a></p>
              </Detail>
            </Section>

            <Section id="recommendations" lead="Диагностика задаёт контекст. Поиск по каталогу ограничивает список вариантов, а ответ проходит проверку перед сохранением.">
              <Flow caption="Последовательность обработки в режиме с очередью" steps={[
                ["Браузер и API", "Получают ответы и формируют профиль"],
                ["Очередь", "Хранит задачу и статус ожидания"],
                ["Worker и поиск", "Подбирают профессии и возможности из каталога"],
                ["Модель и проверка", "Формируют и проверяют рекомендации, если модель доступна"],
                ["База и интерфейс", "Сохраняют результат и показывают его пользователю"],
              ]} />
              <div className={styles.example}>
                <h3>Синтетический пример для 9–11 классов</h3>
                <p>Школьнику нравится чертить детали и собирать модели. Можно исследовать профессию «Инженер-конструктор», а затем открыть связанную с ней карточку «Машиностроение» в УрФУ. Связь профессии и программы есть в каталоге. Приём на программу уточняется у вуза.</p>
              </div>
              <Detail title="Когда используется модель и что происходит при сбое">
                <dl className={styles.definitionGrid}>
                  <div><dt>Генерация с моделью</dt><dd>RAG находит релевантные записи каталога. Модель формирует ответ с этим контекстом, а приложение проверяет результат и его связи с каталогом.</dd></div>
                  <div><dt>Резервный режим</dt><dd>Если семантический поиск недоступен, используется поиск по тексту. Если модель недоступна или результатов диагностики мало, подбор может опираться на каталог и правила возраста.</dd></div>
                  <div><dt>Демо</dt><dd>Демонстрационный сценарий начинает работу с синтетического профиля. Результат просмотра демо не подтверждает соединение с рабочим шлюзом.</dd></div>
                </dl>
                <p><a href={evidence.pipeline}>Логика подбора и проверки рекомендаций</a></p>
              </Detail>
            </Section>

            <Section id="data" lead="Каталог связывает профессию с реальными возможностями. Сохранённый маршрут показывает выбор школьника и его прогресс.">
              <Flow caption="Сущности регионального каталога" steps={[
                ["Профессия", "Запись в справочнике"],
                ["Проба или программа", "Связанная возможность"],
                ["Организация", "Проводит пробу или реализует программу"],
              ]} />
              <Flow caption="Что хранится в плане" steps={[
                ["Диагностика", "Ответы и контекст попытки"],
                ["Рекомендации", "Варианты для следующего шага"],
                ["Пункт маршрута", "Возможность, которую выбрал школьник"],
                ["Прогресс", "Статус выполнения и рефлексия"],
              ]} />
              <p>В кандидате для аккаунта используется один план для привязанных диагностик. У анонимного пользователя план принадлежит сессии. PDF из аккаунта показывает общий план, а результаты диагностики берёт из выбранной попытки.</p>
              <dl className={styles.counts} aria-label="Объём проверенного каталога">
                <div><dt>Профессий</dt><dd>152</dd></div>
                <div><dt>Проб</dt><dd>184</dd></div>
                <div><dt>Программ</dt><dd>337</dd></div>
              </dl>
              <p className={styles.note}>Срез Data Freeze 1, версия data_freeze_1_json_v1. Состав и связи сверены {evidence.date} в изолированной среде.</p>
              <Detail title="Что сохраняется и какие материалы доступны">
                <ul>
                  <li>После обновления страницы можно продолжить сохранённую диагностику или проверить уже принятую задачу генерации.</li>
                  <li>После входа и привязки диагностики видны сохранения аккаунта. Новая привязанная диагностика сохраняет собственные ответы и рекомендации, а план остаётся общим.</li>
                  <li>В утверждённом срезе есть 42 самостоятельных задания. Расширенный набор заданий AN-05 и факты для мастерской AN-04 проходят отдельное согласование.</li>
                </ul>
                <p><a href={evidence.catalog}>Срез каталога</a> · <a href={evidence.route}>Модель плана аккаунта</a></p>
              </Detail>
            </Section>

            <Section id="safety" lead="Мастерская помогает уточнить детали о профессии. Возраст, тема вопроса и факты проверяются на разных этапах.">
              <Flow caption="Как мастерская обрабатывает вопрос" steps={[
                ["Вопрос", "Школьник спрашивает о выбранной профессии"],
                ["Тема и возраст", "Система применяет правила и доступный режим OOD"],
                ["Поиск сведений", "Подбираются факты из разрешённых источников"],
                ["Ответ или уточнение", "Интерфейс показывает ответ, просит уточнить или возвращает к теме"],
              ]} />
              <p>Правила определяют, какие темы и данные допустимы. OOD помогает распознать вопросы вне темы, а модель формулирует ответ по доступным фактам. Доступ к сохранённым результатам проверяется по владельцу сессии или аккаунта.</p>
              <Detail title="Какие проверки уже подтверждены">
                <p>На стенде проверены возрастные ограничения, изоляция тестовых аккаунтов и реакции мастерской на вопросы вне темы. Классификатор OOD прошёл технический прогон в исследовательском режиме. Для применения в качестве обязательного фильтра нужна отдельная приёмка.</p>
                <p><a href={evidence.safety}>Критерии допуска OOD</a> · <a href={evidence.e2e}>Браузерные проверки</a></p>
              </Detail>
            </Section>

            <Section id="testing" lead="Доступен изолированный показ на синтетических профилях. Для пилота и эксплуатации нужна отдельная приёмка рабочей среды.">
              <p className={styles.note}>Проверенный срез от {evidence.date}, коммит <a href={evidence.commit}>{evidence.sha}</a>.</p>
              <div className={styles.cards}>
                <article><h3>56 сценариев</h3><p>Playwright в GitHub Actions. Проверены пользовательские пути, включая демопрофили и переходы по маршруту.</p></article>
                <article><h3>20 + 180 задач</h3><p>20 выполняемых и до 180 ожидающих. Это до 200 принятых задач в изолированной очереди.</p></article>
                <article><h3>500 клиентов чтения</h3><p>2 000 запросов к публичным API на стенде. Все получили HTTP 200, p95 составил 2,64 секунды.</p></article>
              </div>
              <p className={styles.callout}>У 500 клиентов чтения было до одного HTTP-запроса за раз на клиента. Фактическую квоту рабочего AI Gateway и 500 полных пользовательских сессий ещё предстоит проверить.</p>
              <dl className={styles.release}>
                <div><dt>Демонстрация</dt><dd>Можно показать изолированную сборку с синтетическими профилями.</dd></div>
                <div><dt>Школьный пилот</dt><dd>Нужны доступная рабочая площадка и сквозные проверки данных, ИИ, почты и мер защиты.</dd></div>
                <div><dt>Эксплуатация</dt><dd>Дополнительно нужно подтвердить восстановление рабочей базы и нагрузку на полном сценарии.</dd></div>
              </dl>
              <Detail title="Результаты стенда и рабочей площадки">
                <p>В GitHub Actions прошли 8 из 9 проверок кандидата. Изолированные проверки включали PostgreSQL, восстановление из тестовой копии и перезапуск Worker. Публичный сценарий при проверке 13 декабря получил HTTP 404. Живая приёмка Gateway, семантического поиска и почтовой доставки остаётся открытой.</p>
                <ul className={styles.evidenceLinks}>
                  <li><a href={evidence.review}>Все проверки кандидата</a></li>
                  <li><a href={evidence.postgres}>PostgreSQL и очередь</a></li>
                  <li><a href={evidence.portability}>Сборка и восстановление</a></li>
                  <li><a href={evidence.publicCheck}>Публичная проверка</a></li>
                  <li><a href={evidence.latestReview}>Последний отчёт приёмки</a></li>
                  <li><a href={evidence.capacity}>Критерии нагрузки</a></li>
                  <li><a href={evidence.report}>Отчёт со стендовыми замерами</a></li>
                </ul>
              </Detail>
            </Section>

            <Section id="team" lead="«Вектор» объединяет продуктовую и методологическую работу, подготовку региональных данных и разработку сервиса.">
              <div className={styles.cards}>
                <article><h3>Продукт и методология</h3><p>Возрастные сценарии, диагностические материалы и критерии приёмки.</p></article>
                <article><h3>Каталог и ИИ</h3><p>Проверка источников, связи между возможностями и качество рекомендаций.</p></article>
                <article><h3>Разработка и испытания</h3><p>Интерфейс, API, сохранение данных, устойчивость и интеграционные проверки.</p></article>
              </div>
              <h3 className={styles.faqTitle}>Вопросы комиссии</h3>
              {questions.map(({ question, answer, href, link }) => (
                <Detail key={question} title={question}>
                  <p>{answer}</p>
                  <a href={href}>{link}</a>
                </Detail>
              ))}
            </Section>
          </div>
        </div>
      </main>

      <footer className={styles.footer}>
        <Link className="brand" href="/" aria-label="Вектор — на главную"><VectorLogo /></Link>
        <Link href="/how-it-works">Как работает «Вектор»</Link>
        <Link href="/about" aria-current="page">О проекте</Link>
      </footer>
    </>
  );
}
