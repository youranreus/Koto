export function useMDXComponents(extra) {
  return { h2: ({ children }) => <h2 id={children}>{children}</h2>, ...extra };
}
