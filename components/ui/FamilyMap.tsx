'use client';

/**
 * Family map: city-level pins for where living members live, where members
 * who have passed died and are buried, and where people were born. Rendered only inside the
 * signed-in dashboard, from the members /api/family already returned; the
 * coordinates on them were rounded to city level on the server (lib/geo).
 *
 * Leaflet is loaded on mount (it touches `window`), and FamilyTreeView loads
 * this whole component with next/dynamic, so none of it is in the tree's
 * bundle. Popups and tooltips are built with DOM calls, never innerHTML (a
 * string given to Leaflet is written as HTML), because names and
 * places are user-entered text.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import type * as Leaflet from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { FamilyMember, GeoKind } from '@/types';
import { DEFAULT_MAP_FILTERS, groupPins, pinNote, selectPins, type MapFilters, type MapGroup } from '@/lib/geo/mapFilters';

interface FamilyMapProps {
  members: FamilyMember[];
  onSelectMember: (member: FamilyMember) => void;
  /** The signed-in person's own family member record, if their account is linked. */
  selfMember?: FamilyMember | null;
  onSetSelfHidden?: (hidden: boolean) => Promise<void>;
}

const KIND_COLOR: Record<GeoKind, string> = {
  home: '#2563eb', // blue: lives here
  death: '#6b7280', // grey: passed here
  birth: '#d97706', // amber: born here
  burial: '#047857', // green: buried here
};
const MIXED_COLOR = '#7c3aed';

function fullName(m: FamilyMember): string {
  return [m.firstName, m.middleName, m.lastName].filter(Boolean).join(' ');
}

function groupColor(g: MapGroup): string {
  return g.kinds.length === 1 ? KIND_COLOR[g.kinds[0]] : MIXED_COLOR;
}

export default function FamilyMap({ members, onSelectMember, selfMember, onSetSelfHidden }: FamilyMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<Leaflet.Map | null>(null);
  const layerRef = useRef<Leaflet.LayerGroup | null>(null);
  const leafletRef = useRef<typeof Leaflet | null>(null);
  const onSelectRef = useRef(onSelectMember);
  const [ready, setReady] = useState(false);
  const [filters, setFilters] = useState<MapFilters>(DEFAULT_MAP_FILTERS);
  const [savingSelf, setSavingSelf] = useState(false);
  const [selfError, setSelfError] = useState<string | null>(null);

  useEffect(() => {
    onSelectRef.current = onSelectMember;
  }, [onSelectMember]);

  const pins = useMemo(() => selectPins(members, filters), [members, filters]);
  const groups = useMemo(() => groupPins(pins), [pins]);
  const mappedPeople = useMemo(() => new Set(pins.map((p) => p.member.id)).size, [pins]);

  // Create the map once.
  useEffect(() => {
    let cancelled = false;
    import('leaflet').then((mod) => {
      const L = (mod.default ?? mod) as typeof Leaflet;
      if (cancelled || !containerRef.current || mapRef.current) return;
      const map = L.map(containerRef.current, {
        center: [35, -30],
        zoom: 2,
        minZoom: 2,
        // City-level data: no point zooming to streets.
        maxZoom: 11,
        worldCopyJump: true,
      });
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 11,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      }).addTo(map);
      leafletRef.current = L;
      mapRef.current = map;
      layerRef.current = L.layerGroup().addTo(map);
      setReady(true);
    });
    return () => {
      cancelled = true;
      mapRef.current?.remove();
      mapRef.current = null;
      layerRef.current = null;
    };
  }, []);

  // Redraw markers whenever the filtered groups change.
  useEffect(() => {
    const L = leafletRef.current;
    const map = mapRef.current;
    const layer = layerRef.current;
    if (!ready || !L || !map || !layer) return;

    layer.clearLayers();
    for (const g of groups) {
      const color = groupColor(g);
      const marker = L.circleMarker([g.lat, g.lng], {
        radius: 6 + Math.min(10, Math.round(Math.sqrt(g.pins.length) * 2)),
        color: '#ffffff',
        weight: 2,
        fillColor: color,
        fillOpacity: 0.85,
      });
      // A DOM node, not a string: Leaflet writes a string tooltip with
      // innerHTML, and the label is admin-typed place text.
      marker.bindTooltip(tooltipContent(g));
      marker.bindPopup(() => popupContent(g, (m) => {
        map.closePopup();
        onSelectRef.current(m);
      }));
      layer.addLayer(marker);
    }

    if (groups.length > 0) {
      const bounds = L.latLngBounds(groups.map((g) => [g.lat, g.lng] as [number, number]));
      map.fitBounds(bounds, { padding: [30, 30], maxZoom: 6 });
    }
  }, [ready, groups]);

  async function toggleSelf() {
    if (!selfMember || !onSetSelfHidden) return;
    setSavingSelf(true);
    setSelfError(null);
    try {
      await onSetSelfHidden(!selfMember.hideFromMap);
    } catch (err) {
      setSelfError(err instanceof Error ? err.message : 'Could not update');
    } finally {
      setSavingSelf(false);
    }
  }

  const layerToggles: { key: 'living' | 'passed' | 'buried' | 'born'; label: string; kind: GeoKind }[] = [
    { key: 'living', label: 'Where we live', kind: 'home' },
    { key: 'passed', label: 'Where they passed', kind: 'death' },
    { key: 'buried', label: 'Where they are buried', kind: 'burial' },
    { key: 'born', label: 'Where we were born', kind: 'birth' },
  ];

  return (
    <div className="space-y-3">
      <div className="card space-y-3">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          {layerToggles.map((t) => (
            <label key={t.key} className="flex items-center gap-2 cursor-pointer text-sm font-ui">
              <input
                type="checkbox"
                checked={!!filters[t.key]}
                onChange={(e) => setFilters({ ...filters, [t.key]: e.target.checked })}
                className="w-4 h-4 rounded border-gray-300"
              />
              <span
                className="inline-block w-3 h-3 rounded-full border border-white shadow"
                style={{ backgroundColor: KIND_COLOR[t.kind] }}
                aria-hidden
              />
              {t.label}
            </label>
          ))}
          <label className="flex items-center gap-2 text-sm font-ui">
            Born in
            <input
              type="search"
              value={filters.bornIn ?? ''}
              onChange={(e) => setFilters({ ...filters, bornIn: e.target.value })}
              placeholder="e.g. Brooklyn, Poland"
              className="input py-1 text-sm w-48"
            />
          </label>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-text/60">
          <span>
            {mappedPeople} {mappedPeople === 1 ? 'person' : 'people'} in {groups.length}{' '}
            {groups.length === 1 ? 'place' : 'places'}. Pins show the city only, never a street address.
          </span>
          {selfMember && onSetSelfHidden && (
            <span className="flex items-center gap-2">
              {selfMember.hideFromMap
                ? 'You are hidden from the map, and your street address from the directory.'
                : 'You are shown on the map.'}
              <button
                type="button"
                title="Hides your pins from the map and your street address from other members (your city still shows)"
                onClick={toggleSelf}
                disabled={savingSelf}
                className="px-2 py-1 rounded border border-gray-300 hover:bg-gray-50 disabled:opacity-50"
              >
                {savingSelf ? 'Saving…' : selfMember.hideFromMap ? 'Show me' : 'Hide me from the map'}
              </button>
              {selfError && <span className="text-red-600">{selfError}</span>}
            </span>
          )}
        </div>
      </div>

      {/* isolate: Leaflet's panes use z-index up to 1000; keep them under the modals */}
      <div className="isolate rounded-lg overflow-hidden border border-gray-200 shadow-sm">
        <div ref={containerRef} className="h-[60vh] min-h-[320px] w-full bg-gray-100" aria-label="Family map" />
      </div>

      {groups.length > 0 && (
        <details className="card">
          <summary className="cursor-pointer text-sm font-ui font-semibold">List of places</summary>
          <ul className="mt-3 space-y-2 text-sm">
            {groups.map((g) => (
              <li key={`${g.lat},${g.lng}`}>
                <span className="font-semibold">{g.label}</span>
                <span className="text-text/50"> · </span>
                {g.pins.map((p, i) => (
                  <span key={`${p.member.id}-${p.kind}`}>
                    {i > 0 && ', '}
                    <button
                      type="button"
                      onClick={() => onSelectMember(p.member)}
                      className="text-primary hover:underline"
                    >
                      {fullName(p.member)}
                    </button>
                    <span className="text-text/50"> ({pinNote(p)})</span>
                  </span>
                ))}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function tooltipContent(group: MapGroup): HTMLElement {
  const tip = document.createElement('span');
  tip.textContent = `${group.label} (${group.pins.length})`;
  return tip;
}

function popupContent(group: MapGroup, onPick: (m: FamilyMember) => void): HTMLElement {
  const root = document.createElement('div');
  root.style.maxHeight = '240px';
  root.style.overflowY = 'auto';
  const title = document.createElement('div');
  title.textContent = group.label;
  title.style.fontWeight = '600';
  title.style.marginBottom = '4px';
  root.appendChild(title);
  const list = document.createElement('ul');
  list.style.margin = '0';
  list.style.padding = '0';
  list.style.listStyle = 'none';
  for (const p of group.pins) {
    const li = document.createElement('li');
    li.style.padding = '2px 0';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = fullName(p.member);
    btn.style.color = '#1d4ed8';
    btn.style.textDecoration = 'underline';
    btn.style.cursor = 'pointer';
    btn.addEventListener('click', () => onPick(p.member));
    const note = document.createElement('span');
    note.textContent = ` (${pinNote(p)})`;
    note.style.color = '#6b7280';
    li.appendChild(btn);
    li.appendChild(note);
    list.appendChild(li);
  }
  root.appendChild(list);
  return root;
}
