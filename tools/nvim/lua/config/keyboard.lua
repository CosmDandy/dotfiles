local M = {}

local abc = [[a b c d e f g h i j k l m n o p q r s t u v w x y z A B C D E F G H I J K L M N O P Q R S T U V W X Y Z - _ ' ; \ , / . " : | < ? >]]
local graphite =
  'л й м у д г п о ж з т ц с ф ш ь я ы а в щ и к ч р е Л Й М У Д Г П О Ж З Т Ц С Ф Ш Ь Я Ы А В Щ И К Ч Р Е ю Ю н х ё э ъ б Н Х Ё Э Ъ Б'
local to_graphite, to_abc, langmap = {}, {}, {}
local russian = vim.split(graphite, ' ', { plain = true })
for i, key in ipairs(vim.split(abc, ' ', { plain = true })) do
  local ru = russian[i]
  to_graphite[key], to_abc[ru] = ru, key
  langmap[i] = ru .. vim.fn.escape(key, ';,"|\\')
end

function M.setup()
  vim.opt.langmap = table.concat(langmap, ',')
end

function M.to_abc(key)
  return to_abc[key] or key
end

local function command_modes(mode)
  return vim.tbl_filter(function(m)
    return m == '' or m == 'n' or m == 'v' or m == 'x' or m == 'o'
  end, type(mode) == 'table' and mode or { mode })
end

function M.to_graphite(lhs)
  local parts = {}
  local i = 1
  while i <= #lhs do
    local token = lhs:match('^(<[^<>]+>)', i)
    if token then
      parts[#parts + 1] = token:lower() == '<lt>' and to_graphite['<'] or token
      i = i + #token
    else
      local ch = lhs:sub(i, i)
      parts[#parts + 1] = to_graphite[ch] or ch
      i = i + 1
    end
  end
  return table.concat(parts)
end

-- Use Graphite aliases for configured command mappings; `langmap` handles native commands.
-- Leave text-entry modes alone.
function M.map(mode, lhs, rhs, opts)
  vim.keymap.set(mode, lhs, rhs, opts)
  local ru, modes = M.to_graphite(lhs), command_modes(mode)
  if ru ~= lhs and #modes > 0 then
    vim.keymap.set(modes, ru, rhs, vim.tbl_extend('force', opts or {}, { desc = 'which_key_ignore' }))
  end
end

function M.keys(keys)
  local extra = {}
  for _, key in ipairs(keys) do
    local ru, modes = M.to_graphite(key[1]), command_modes(key.mode or 'n')
    if ru ~= key[1] and #modes > 0 then
      extra[#extra + 1] = vim.tbl_extend('force', key, { [1] = ru, mode = modes, desc = 'which_key_ignore' })
    end
  end
  return vim.list_extend(keys, extra)
end

return M
