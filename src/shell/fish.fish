function _dgt_preexec --on-event fish_preexec
    printf '\e]2;dgt:busy:%s\a' (string replace -ar '[[:cntrl:]]' ' ' -- "$argv[1]")
end
function _dgt_precmd --on-event fish_prompt
    printf '\e]2;dgt:idle:%s\a' (string replace -ar '[[:cntrl:]]' ' ' -- "$PWD")
end
