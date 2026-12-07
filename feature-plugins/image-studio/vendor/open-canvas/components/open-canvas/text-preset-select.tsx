import { findImageStudioPreset, imageStudioPresetGroups, imageStudioPresets } from "../../../../../../src/shared/imageStudioPresets";

export function TextPresetSelect({ presetId, text, onChange }: { presetId?: string; text: string; onChange: (presetId: string, text: string) => void }) {
  return <label className="oc-text-preset">预设<select aria-label="文本节点预设" value={presetId || ""} onChange={event => {
    const next = findImageStudioPreset(event.target.value);
    const previous = findImageStudioPreset(presetId)?.prompt;
    const rest = previous && (text === previous || text.startsWith(previous + "\n\n")) ? text.slice(previous.length).trimStart() : text;
    onChange(next?.id ?? "", [next?.prompt, rest].filter(Boolean).join("\n\n"));
  }}>
    <option value="">无预设</option>
    {imageStudioPresetGroups.map(group => <optgroup key={group} label={group}>
      {imageStudioPresets.filter(item => item.group === group).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
    </optgroup>)}
  </select></label>;
}
