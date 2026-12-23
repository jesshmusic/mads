import { hasFeature } from './features.ts';
import { useState } from 'react';
import { Tabs } from 'antd';
import { Button } from './Controls.tsx';
import { hasSuggestion, suggestionCategories, type Suggestion } from './guidanceSuggestions.ts';
import './GuidanceSuggestions.css';

/**
 * Optional wording the customer can add to their guidance. Browse by category, read the actual text, insert it.
 * The parent owns the guidance draft and applies the text (insertSuggestion / removeSuggestion); inserted text is
 * the customer's own and this component keeps no record of it.
 */
export function GuidanceSuggestions({ guidance, onInsert, onRemove, disabled }: {
  guidance: string;
  onInsert: (text: string, suggestion: Suggestion) => void;
  onRemove?: (text: string, suggestion: Suggestion) => void;
  disabled?: boolean;
}) {
  const [category, setCategory] = useState(suggestionCategories[0].id);
  return <section className="gsug" aria-label="Guidance suggestions">
    <p className="meta">Optional wording you can add to your guidance. It becomes ordinary text you can edit or delete; MADS does not track it.</p>
    <Tabs className="gsug-body" tabPosition="left" aria-label="Suggestion categories" activeKey={category} onChange={setCategory} destroyInactiveTabPane
      items={suggestionCategories.filter(c=>c.id!=='tasks'||hasFeature('board')).map(c => ({ key: c.id, label: c.title, children: <div className="gsug-list">
        <ul>
          {c.suggestions.map(x => {
            const added = hasSuggestion(guidance, x);
            return <li key={x.id}>
              <div className="gsug-text"><strong>{x.title}</strong><p>{x.text}</p></div>
              {added
                ? <span className="gsug-added"><span className="meta">Already in your guidance</span>
                  {onRemove && <Button disabled={disabled} aria-label={`Remove ${x.title}`} onClick={() => onRemove(x.text, x)}>Remove</Button>}</span>
                : <Button disabled={disabled} aria-label={`Add ${x.title}`} onClick={() => onInsert(x.text, x)}>Add</Button>}
            </li>;
          })}
        </ul>
      </div> }))} />
  </section>;
}
