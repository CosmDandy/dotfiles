vim.opt.runtimepath:prepend("tools/nvim")
vim.opt.runtimepath:prepend(vim.fn.stdpath("data") .. "/lazy/mini.nvim")
require("plugins.tools.mini").config()
local statusline = require("mini.statusline")
local api = vim.api
local buf = api.nvim_get_current_buf()
local first = api.nvim_create_namespace("first")
local second = api.nvim_create_namespace("second")
local severity = vim.diagnostic.severity
local function diagnostic(level)
	return { lnum = 0, col = 0, severity = level, message = "test" }
end

local function check_counts(errors, warnings)
	local line = statusline.active()
	local expected = (" %%#DiagnosticError#%d %%#DiagnosticWarn#%d "):format(errors, warnings)
	assert(line:find(expected, 1, true), line)
end

assert(vim.lsp)
check_counts(0, 0)
vim.diagnostic.set(first, buf, { diagnostic(severity.ERROR), diagnostic(severity.INFO) })
vim.diagnostic.set(second, buf, { diagnostic(severity.WARN), diagnostic(severity.ERROR) })
check_counts(2, 1)
api.nvim_set_current_buf(api.nvim_create_buf(true, false))
check_counts(0, 0)
api.nvim_set_current_buf(buf)
check_counts(2, 1)
for _, ft in ipairs({ "oil", "snacks_picker_input" }) do
	vim.bo.filetype = ft
	assert(not statusline.active():find("Diagnostic"))
end
vim.bo.filetype = "yaml"
vim.diagnostic.reset(second, buf)
check_counts(1, 0)
vim.diagnostic.reset(first, buf)
check_counts(0, 0)

local opts = require("plugins.editor.autoformat").opts
local root = vim.fn.tempname() .. "/"
local function check_yaml(path, lines, skip)
	api.nvim_buf_set_name(buf, root .. path)
	api.nvim_buf_set_lines(buf, 0, -1, false, lines)
	local result = opts.formatters_by_ft.yaml(buf)
	assert(
		vim.deep_equal(result, skip and { lsp_format = "never" } or { "yamlfmt" }),
		path .. ": " .. vim.inspect(lines)
	)
end

check_yaml("test.yml", { "key: value", "map: { a: 1 }", 'quoted: "{{ var }}"' }, false)
for _, line in ipairs({
	"key: {{ var }}",
	"  - a.b: { { var } }",
	"- {{ var }}",
	"  - { { var } }",
	"sops:",
	"kind: CustomResourceDefinition",
}) do
	check_yaml("test.yml", { "key: value", line }, true)
end
check_yaml("test.yml", { "$ANSIBLE_VAULT;1.1;AES256" }, true)
for _, path in ipairs({
	"templates/a.yml",
	".gitlab-ci.yml",
	".gitlab-ci.yaml",
	".gitlab/ci/a.yml",
	"ci-cd/a.yml",
	"gitlab-templates/a.yml",
}) do
	check_yaml(path, { "key: value" }, true)
end
vim.bo.filetype = "helm"
check_yaml("test.yml", { "key: value" }, true)
vim.bo.filetype = "yaml"
assert(opts.format_on_save(buf).timeout_ms == 3000)
for _, path in ipairs({ "vendor/a.yml", "roles/test/files/a.yml" }) do
	api.nvim_buf_set_name(buf, root .. path)
	assert(opts.format_on_save(buf) == false)
end
local file = vim.fn.tempname()
api.nvim_buf_set_name(buf, file)
for _, size in ipairs({ 102400, 102401 }) do
	vim.fn.writefile({ string.rep("x", size) }, file, "b")
	local result = opts.format_on_save(buf)
	vim.fn.delete(file)
	assert((result == false) == (size > 102400))
end
print("PASS: statusline diagnostic counts and YAML formatting decisions")
