-- Helm-ls proxies a private yamlls for chart templates. Keep `helm` out of standalone yamlls to
-- avoid duplicate diagnostics.
return {
  filetypes = { 'helm', 'yaml.helm-values' },
  settings = {
    ['helm-ls'] = {
      logLevel = 'info',
      valuesFiles = {
        mainValuesFile = 'values.yaml',
        lintOverlayValuesFile = 'values.lint.yaml',
        additionalValuesFilesGlobPattern = 'values*.yaml',
      },
      helmLint = {
        enabled = true,
      },
      yamlls = {
        enabled = true,
        path = 'yaml-language-server',
        diagnosticsLimit = 50,
        showDiagnosticsDirectly = false,
        enabledForFilesGlob = '*.{yaml,yml}',
        initTimeoutSeconds = 3,
        config = {
          schemas = {
            kubernetes = 'templates/**',
          },
          completion = true,
          hover = true,
        },
      },
    },
  },
}
