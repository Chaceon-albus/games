/** The only way into the game from the main bundle, so that everything behind it loads on demand. */
export const loadGomokuPage = () => import('./page')
