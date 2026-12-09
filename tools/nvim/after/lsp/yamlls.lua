-- Prefer cached CRD schemas for offline use; fall back to upstream URLs.
local cache_dir = (vim.env.XDG_CACHE_HOME or (vim.env.HOME .. '/.cache')) .. '/yaml-schemas'
local function cached(rel, url)
  local p = cache_dir .. '/' .. rel
  if vim.uv.fs_stat(p) then
    return 'file://' .. p
  end
  return url
end
local function crd(rel)
  return cached(rel, 'https://raw.githubusercontent.com/datreeio/CRDs-catalog/main/' .. rel)
end

-- Activation refreshes the GitLab CI cache to avoid intermittent schema loss.
local gitlab_ci_url = 'https://gitlab.com/gitlab-org/gitlab-foss/-/raw/master/app/assets/javascripts/editor/schema/ci.json'

-- NOTE: a key equal to a schemastore URL REPLACES that entry's globs; any other URL for
-- the same schema attaches it a second time (GitHub Workflow did, as json.* and www.*).
-- Compose has no entry at all: the catalogue already maps docker-compose*/compose*.
-- NOTE: yamlls prefixes every glob with `**/` and matches with picomatch in bash mode, so
-- a single `*` also crosses `/`, and a `!` exclusion turns into `**/!…` and excludes
-- nothing — never write one here. picomatch runs without `dot`: a `*` right after `/`
-- skips dot-files, which need a `.*` glob of their own.
local custom_schemas = {
  ['https://www.schemastore.org/github-workflow.json'] = { '/.github/workflows/*.{yml,yaml}', '/.github/workflows/*.tpl' },
  -- Cover GitLab includes and dotfiles; remove the catalogue entry because a cached `file://`
  -- key cannot replace it.
  [cached('gitlab-ci.json', gitlab_ci_url)] = {
    '**/.gitlab-ci.yml',
    '**/.gitlab-ci.yaml',
    '**/*.gitlab-ci.yml',
    '**/*.gitlab-ci.yaml',
    '**/.gitlab/ci/*.{yml,yaml}',
    '**/.gitlab/ci/.*.{yml,yaml}',
    '**/ci-cd/*.{yml,yaml}',
    '**/ci-cd/**/.*.{yml,yaml}',
    '**/gitlab-templates/*.{yml,yaml}',
    '**/gitlab-templates/.*.{yml,yaml}',
  },
  -- Retain the catalogue's `site.yml` aliases when replacing its playbook globs.
  ['https://raw.githubusercontent.com/ansible/ansible-lint/main/src/ansiblelint/schemas/ansible.json#/$defs/playbook'] = {
    '**/*playbook*.yml',
    '**/*playbook*.yaml',
    '**/playbooks/*.yml',
    '**/playbooks/*.yaml',
    '**/site.yml',
    '**/site.yaml',
  },
  -- Use kind-based globs for CRDs outside the built-in Kubernetes schema.
  [crd 'argoproj.io/application_v1alpha1.json'] = {
    '**/argocd/*.yaml',
    '**/bootstrap/root-app.yaml',
  },
  [crd 'gateway.networking.k8s.io/gateway_v1.json'] = { '**/gateway.yaml' },
  [crd 'gateway.networking.k8s.io/gatewayclass_v1.json'] = { '**/gatewayclass.yaml' },
  -- NOTE: Use singular suffixes so CRD definition files do not get the resource schema.
  [crd 'gateway.networking.k8s.io/httproute_v1.json'] = { '**/*httproute.yaml' },
  [crd 'gateway.networking.k8s.io/referencegrant_v1beta1.json'] = { '**/*referencegrant.yaml' },

  -- NOTE: `kubernetes` selects a schema by GVK. Match conventional filenames here and detect
  -- other core manifests by content; broad directory globs misclassify values and CRDs.
  kubernetes = { '**/*.k8s.yaml' },
}

-- API groups eligible for the built-in Kubernetes schema.
local core_groups = {}
for _, g in ipairs {
  '',
  'apps',
  'batch',
  'autoscaling',
  'policy',
  'networking.k8s.io',
  'rbac.authorization.k8s.io',
  'storage.k8s.io',
  'scheduling.k8s.io',
  'coordination.k8s.io',
  'discovery.k8s.io',
  'node.k8s.io',
  'certificates.k8s.io',
  'admissionregistration.k8s.io',
  'apiextensions.k8s.io',
  'apiregistration.k8s.io',
  'events.k8s.io',
  'flowcontrol.apiserver.k8s.io',
  'resource.k8s.io',
} do
  core_groups[g] = true
end

local function is_core_manifest(bufnr)
  local api, kind
  for _, line in ipairs(vim.api.nvim_buf_get_lines(bufnr, 0, 40, false)) do
    api = api or line:match '^apiVersion:%s*["\']?([%w%./-]+)'
    kind = kind or line:match '^kind:%s*%w'
    if api and kind then
      return core_groups[api:match '^(.*)/[^/]+$' or ''] == true
    end
  end
  return false
end

return {
  filetypes = { 'yaml', 'yaml.ansible', 'yaml.docker-compose', 'yaml.helm-values' },

  -- NOTE: Require SchemaStore in `before_init`, after plugin loading, not while evaluating the
  -- config.
  before_init = function(_, new_config)
    new_config.settings = new_config.settings or {}
    new_config.settings.yaml = new_config.settings.yaml or {}
    -- schemastore covers everything, custom_schemas win on the same key
    local schemas = require('schemastore').yaml.schemas()
    schemas[gitlab_ci_url] = nil
    -- Symfony's **/config/services.yaml glob caught a Homepage dashboard config
    for url in pairs(schemas) do
      if url:find('symfony', 1, true) and url:find('services.schema.json', 1, true) then
        schemas[url] = nil
      end
    end
    for url, globs in pairs(custom_schemas) do
      schemas[url] = vim.deepcopy(globs)
    end
    new_config.settings.yaml.schemas = schemas
  end,

  -- Detect core manifests by content without tagging neighbouring YAML files.
  on_attach = function(client, bufnr)
    local path = vim.api.nvim_buf_get_name(bufnr)
    if path == '' or not is_core_manifest(bufnr) then
      return
    end
    -- NOTE: Register the absolute path so identically named files do not match. Skip glob
    -- metacharacters.
    if path:find '[%[%]{}()*?!]' then
      return
    end
    local schemas = client.settings.yaml.schemas
    if not vim.tbl_contains(schemas.kubernetes, path) then
      table.insert(schemas.kubernetes, path)
      client:notify('workspace/didChangeConfiguration', { settings = client.settings })
    end
  end,

  settings = {
    yaml = {
      -- NOTE: Disable the server catalogue to avoid duplicates and preserve SchemaStore
      -- filtering.
      schemaStore = {
        enable = false,
        url = '',
      },
      validate = true,
      completion = true,
      hover = true,
      format = {
        enable = true,
        singleQuote = false,
        bracketSpacing = true,
      },
      customTags = {
        '!vault',
        '!encrypted/pkcs1-oaep',
        '!reference sequence',
      },
    },
    redhat = { telemetry = { enabled = false } },
  },

  capabilities = {
    textDocument = {
      foldingRange = {
        dynamicRegistration = false,
        lineFoldingOnly = true,
      },
    },
  },
}
