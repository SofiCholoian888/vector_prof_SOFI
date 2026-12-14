"use client";

type Props = {
  title: string;
  details?: string;
  website?: string;
  onOpen?: () => void;
  selected: boolean;
  onToggle: () => void;
};

export default function RouteOpportunityCard({ title, details, website, onOpen, selected, onToggle }: Props) {
  return <article className="vector-journey-recommendation vector-route-opportunity">
    <h3>{title}</h3>
    {details && <p>{details}</p>}
    <div className="vector-route-opportunity-actions">
      {onOpen && <button type="button" className="pill outline small" onClick={onOpen}>Подробнее</button>}
      {website && <a className="vector-program-link" href={website} target="_blank" rel="noopener noreferrer">Сайт организатора ↗</a>}
      <button type="button" className="pill outline small" aria-pressed={selected} onClick={onToggle}>
        {selected ? "Убрать из плана" : "Сохранить возможность"}
      </button>
    </div>
  </article>;
}
