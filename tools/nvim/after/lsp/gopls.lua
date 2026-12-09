-- Use nixpkgs gopls; Mason would compile it separately in every container.
return {
  settings = {
    gopls = {
      -- Match Conform's gofumpt output on the LSP formatting path.
      gofumpt = true,

      staticcheck = true,
      analyses = {
        nilness = true,
        unusedparams = true,
        -- assigned and never read: the counterpart to the compiler's
        -- unused-variable error, which does not cover struct fields
        unusedwrite = true,
        -- NOTE: gopls 0.23 handles `interface{}` → `any` via `modernize`, not `useany`.
      },

      usePlaceholders = true,

      hints = {
        assignVariableTypes = true,
        compositeLiteralFields = true,
        constantValues = true,
        parameterNames = true,
        rangeVariableTypes = true,
      },

      -- Disable default-on govulncheck code lenses to avoid network calls on refresh.
      codelenses = {
        generate = true,
        test = true,
        tidy = true,
        upgrade_dependency = true,
        run_govulncheck = false,
      },
    },
  },
}
