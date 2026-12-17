# 仅借用一次 ZDOTDIR，后续初始化文件和历史仍由用户自己的配置决定。
if [[ -n $DGT_ZDOTDIR ]]; then
  export ZDOTDIR=$DGT_ZDOTDIR
else
  unset ZDOTDIR
fi
unset DGT_ZDOTDIR
[[ ! -r ${ZDOTDIR:-$HOME}/.zshenv ]] || builtin source "${ZDOTDIR:-$HOME}/.zshenv"

# preexec 的第一个参数保留用户输入的别名、引号和参数，禁用历史时使用展开后的命令。
_dgt_preexec() {
  local line=${1:-$3}
  builtin printf '\033]2;dgt:busy:%s\007' "${line//[[:cntrl:]]/ }"
}
_dgt_precmd() { builtin printf '\033]2;dgt:idle:%s\007' "${PWD//[[:cntrl:]]/ }" }
autoload -Uz add-zsh-hook
add-zsh-hook preexec _dgt_preexec
add-zsh-hook precmd _dgt_precmd
