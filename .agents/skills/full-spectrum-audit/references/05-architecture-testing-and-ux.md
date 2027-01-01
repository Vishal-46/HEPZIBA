# Module 5: Architecture, Testability & Client UX (Dimensions 9, 10 & 11)

## Dimension 9: Architecture, Maintainability & Coupling
- **Separation of Concerns:** Flag business logic embedded inside HTTP controllers/UI components or raw DB queries leaked into presentation layers.
- **Modularity & Hygiene:** Identify circular dependencies, god functions (>60 lines doing multiple tasks), missing startup environment validation, and dead feature flags.

## Dimension 10: Testability & Edge-Case Coverage
- **Critical Path Verification:** Check whether auth boundaries, state machines, financial calculations, and error branches have automated tests.
- **Deterministic Dependencies:** Flag hardcoded `new Date()`, `Math.random()`, or un-mockable external SDK instantiations inside core domain functions.

## Dimension 11: Accessibility (a11y) & Client UX Resilience
- **Offline & Network Flakiness (PWA/Mobile):** Verify optimistic UI rollbacks on failed mutations, cache invalidation strategies, and clear user feedback when offline or degraded.
- **Accessibility & Semantics:** Check interactive elements for semantic HTML, keyboard focus traps/navigation, ARIA attributes, and form error announcements.
