/** A Page Spec with two diagram panels and a block without an id, for the Motion Studio tests. */
export const DIAGRAM_SPEC = `version: 1
meta:
  title: Diagram studio
blocks:
  - type: section
    title: Architecture
    blocks:
      - type: diagram-panel
        id: arch
        title: Request path
        spec:
          diagram_type: architecture
          components: [{ id: client, label: Client }, { id: api, label: API }, { id: db, label: Database }]
          connections: [{ from: client, to: api, label: HTTPS }, { from: api, to: db, label: SQL }]
          boundaries: [{ id: core, label: Core, components: [api, db] }]
  - type: diagram-panel
    id: flow
    title: Order flow
    motion: edge-trace
    spec:
      diagram_type: sequence
      participants: [{ id: a, label: Shop }, { id: b, label: Pay }]
      messages: [{ from: a, to: b, label: charge }, { from: b, to: a, label: ok }]
  - type: card
    title: No id here
    text: A block the patch must address by position.
`;
