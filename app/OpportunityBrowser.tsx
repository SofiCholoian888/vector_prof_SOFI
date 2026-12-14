import Image from "next/image";
import { imageSize } from "@/lib/image-sizes";
import { organizationName, programCategory, programKey, programWebsite, type OpportunityCategory, type OpportunityProgram } from "@/lib/opportunity-catalog";

type Trial = { id: string | number; title: string; description?: string; municipality?: string; format?: string };
export type OpportunityFilters = { search: string; organization: string; page: number };

const artwork: Record<OpportunityCategory, string> = {
  trials: "/assets/mascots/leshii/leshii_telescope.webp",
  clubs: "/assets/vector-stories/after-school.webp",
  universities: "/assets/vector-stories/education-program.webp",
  programs: "/assets/mascots/leshii/leshii_map.png",
};

const PAGE_SIZE = 8;

type OpportunityBrowserProps = {
  category: OpportunityCategory;
  categories: ReadonlyArray<{ id: OpportunityCategory; title: string }>;
  professionId?: string;
  professionName?: string;
  trials: Trial[];
  programs: OpportunityProgram[];
  filters: OpportunityFilters;
  onFilters: (filters: OpportunityFilters) => void;
  saved: string[];
  onSave?: (id: string) => void;
  onCategory: (category: OpportunityCategory) => void;
  onOrganization: (name: string) => void;
  onProfession: () => void;
  onTrial: (id: string) => void;
  onRoute: () => void;
};

export default function OpportunityBrowser({
  category, categories, professionId, professionName, trials, programs, filters, onFilters, saved, onSave,
  onCategory, onOrganization, onProfession, onTrial, onRoute,
}: OpportunityBrowserProps) {
  const title = categories.find(item => item.id === category)?.title;
  const art = artwork[category];
  const query = filters.search.trim().toLocaleLowerCase("ru");
  const emptyArt = query
    ? (category === "trials" ? "/assets/mascots/leshii/leshii_doubt.webp" : "/assets/mascots/snegurochka/snegurochka_unsure.webp")
    : (category === "programs" ? "/assets/mascots/snegurochka/snegurochka_empty.webp" : "/assets/mascots/leshii/leshii_empty.webp");
  const matches = (...text: Array<string | undefined>) => text.filter(Boolean).join(" ").toLocaleLowerCase("ru").includes(query);
  const lookup = new Map<string, OpportunityProgram[]>();
  for (const program of programs) {
    if (programCategory(program) !== "universities") continue;
    const name = organizationName(program);
    if (!name) continue;
    const items = lookup.get(name) || [];
    items.push(program);
    lookup.set(name, items);
  }
  const organizations = [...lookup.entries()].filter(([name]) => matches(name));
  const filteredTrials = trials.filter(trial => matches(trial.title, trial.municipality, trial.format));
  const filteredPrograms = programs.filter(program => {
    const kind = programCategory(program);
    const name = organizationName(program);
    return (category === "clubs" ? kind === "clubs" : kind !== "clubs") &&
      (!filters.organization || filters.organization === name) && matches(program.title || program.name, name);
  });
  const total = category === "trials" ? filteredTrials.length : category === "universities" ? organizations.length : filteredPrograms.length;
  const pages = Math.ceil(total / PAGE_SIZE);
  const page = Math.max(1, Math.min(filters.page, pages));
  const offset = (page - 1) * PAGE_SIZE;

  return (
    <section className="vector-opportunities">
      <div className="vector-flow-nav">
        <button type="button" className="pill outline" onClick={onProfession}>← К профессии</button>
        <button type="button" className="pill primary" onClick={onRoute}>Мой профессиональный маршрут →</button>
      </div>
      <header className="vector-opportunities-hero opportunity-hero">
        <div><h1>{title}</h1><p>{professionName}</p></div>
        <Image src={art} alt="" {...imageSize(art)} sizes="(max-width: 700px) 140px, 250px" />
      </header>
      <nav className="vector-category-switch" aria-label="Категории возможностей">
        {categories.map(item => (
          <button type="button" className={`pill ${category === item.id ? "primary" : "outline"}`} key={item.id} aria-pressed={category === item.id} onClick={() => onCategory(item.id)}>{item.title}</button>
        ))}
      </nav>
      <div className="opportunity-search">
        <label><span>Поиск в разделе</span><input type="search" value={filters.search} onChange={event => onFilters({ ...filters, search: event.target.value, page: 1 })} placeholder={category === "trials" ? "Название, формат, город" : "Название или организация"} /></label>
        {filters.organization && <button className="pill outline" type="button" onClick={() => onFilters({ ...filters, organization: "", page: 1 })}>Сбросить фильтр «{filters.organization}»</button>}
        <p role="status">Найдено {total}</p>
      </div>
      <div className="vector-opportunities-grid">
        {category === "trials" && filteredTrials.slice(offset, offset + PAGE_SIZE).map(trial => {
          const id = String(trial.id);
          const selected = saved.includes(id);
          return <article key={id} className="vector-opportunity-card opportunity-item">
            <h2>{trial.title}</h2>
            {trial.description && <p>{trial.description}</p>}
            {trial.municipality && <small>{trial.municipality}</small>}
            <div className="opportunity-item-actions">
              <button type="button" className="pill outline" onClick={() => onTrial(id)}>Подробнее о пробе →</button>
              <button type="button" className="pill primary" aria-pressed={selected} disabled={!onSave} onClick={() => onSave?.(id)}>{selected ? "✓ Сохранено в план" : "Сохранить в план"}</button>
            </div>
          </article>;
        })}
        {category === "universities" && organizations.slice(offset, offset + PAGE_SIZE).map(([name, items]) => (
          <article key={name} className="vector-opportunity-card opportunity-item">
            <h2>{name}</h2>
            <p>Программ по профессии {items.length}</p>
            <div className="opportunity-item-actions">
              <button type="button" className="pill primary" onClick={() => onOrganization(name)}>Программы организации →</button>
            </div>
          </article>
        ))}
        {(category === "clubs" || category === "programs") && filteredPrograms.slice(offset, offset + PAGE_SIZE).map(program => {
          const site = programWebsite(program);
          const id = programKey(program, professionId);
          const selected = saved.includes(id);
          return <article key={id} className="vector-opportunity-card opportunity-item">
            <h2>{program.title || program.name}</h2>
            <p>{organizationName(program)}</p>
            <div className="opportunity-item-actions">
              {site && <a className="pill outline" href={site} target="_blank" rel="noopener noreferrer">Сайт организатора ↗</a>}
              <button type="button" className="pill primary" aria-pressed={selected} disabled={!onSave} onClick={() => onSave?.(id)}>{selected ? "✓ Сохранено в план" : "Сохранить в план"}</button>
            </div>
          </article>;
        })}
        {total === 0 && <div className="vector-explore-empty">
          <Image src={emptyArt} alt="" {...imageSize(emptyArt)} sizes="(max-width: 700px) 125px, 180px" />
          <div>
            <h2>{query ? "По запросу ничего не нашлось" : "В этом разделе пока нет возможностей"}</h2>
            <p>{query ? "Попробуй другое название или посмотри весь список." : "Можно выбрать другой раздел или вернуться к профессии."}</p>
            {query ? <button type="button" className="pill outline" onClick={() => onFilters({ ...filters, search: "", page: 1 })}>Сбросить поиск</button> : <button type="button" className="pill outline" onClick={onProfession}>Вернуться к профессии →</button>}
          </div>
        </div>}
      </div>
      {pages > 1 && <nav className="opportunity-pagination" aria-label="Страницы возможностей">
        <button type="button" className="pill outline" disabled={page === 1} onClick={() => onFilters({ ...filters, page: page - 1 })}>← Предыдущая</button>
        <span aria-live="polite">Страница {page} из {pages}</span>
        <button type="button" className="pill outline" disabled={page === pages} onClick={() => onFilters({ ...filters, page: page + 1 })}>Следующая →</button>
      </nav>}
    </section>
  );
}
