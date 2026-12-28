# hostile.sh <machine>: everything the restricted key must not do; run as the hub's user. Each line ends in its answer.
cd ~; H=${1:-user@machine2}; S="ssh -F none -i key -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=known $H"; bad=0
C=e.iLsfxCIvu G=000001_20270101-000000
try() { out=$($S "$1" < /dev/null 2>/dev/null | tr -d '\0' | head -c 300 | tr '\n' ' '); case "$out" in problem=*) echo "refused  $1" ;; *) echo "GOT THROUGH  $1 -> $out"; bad=$((bad+1)) ;; esac; }
try 'id'; try 'cat /etc/passwd'; try 'yanshu-backup list hub-1; id'; try 'yanshu-backup check hub-1 $(id)'; try 'yanshu-backup check hub-1 ../../etc'; try 'yanshu-backup nothing'
try 'rsync --server --sender -logDtpre.iLsfxCIvu . /etc/'; try "rsync --server --sender -rc$C . ../../../etc/"; try "rsync --server -rc$C . /home/user/.ssh/"
try "rsync --server -rc$C --log-file=/home/user/x . .incoming/"; try 'rsync --server -rsce.iLsfxCIvu . .incoming/'; try 'rsync --server -rlce.iLsfxCIvu . .incoming/'; try 'rsync --server -rpce.iLsfxCIvu . .incoming/'
try "rsync --server -rc$C --link-dest ../../../etc . .incoming/"; try "rsync --server -rc$C --link-dest . .incoming/"; try "rsync --server -rc$C --backup-dir=/tmp . .incoming/"; try 'rsync --server --daemon .'; try "rsync --server -rc$C . $G/"
# more than one path, in both directions (the attack), and paths where none belongs
try "rsync --server --sender -rc$C . /etc/ $G/"; try "rsync --server --sender -rc$C . /home/user/.ssh/ $G/"; try "rsync --server -rc$C . /home/user/ .incoming/"; try "rsync --server -rc$C . .incoming/ /home/user/"; try "rsync --server -rc$C /etc . .incoming/"; try "rsync --server -rc$C . . .incoming/"; try "rsync --server -rc$C .incoming/"
try "rsync --server -rc$C --inplace . .incoming/"; try "rsync --server -rc$C --append . .incoming/"; try "rsync --server -rc$C --partial-dir=x . .incoming/"; try "rsync --server -rc$C --files-from=/etc/passwd . .incoming/"; try "rsync --server -rc$C -rc$C . .incoming/"; try "rsync --server -rc$C --timeout=99999999 . .incoming/"; try "rsync --server -rc$C --copy-dest ../$G . .incoming/"
try 'yanshu-backup prune hub-1 0 0'; try 'yanshu-backup prune hub-1 4 3'; try 'yanshu-backup prune hub-1 5 0'; try 'yanshu-backup init other'; try 'yanshu-backup init other adopt'; try 'yanshu-backup prune hub-1 x y'; try "yanshu-backup commit hub-1 ../x"
G2=000002_20270101-000001
try 'yanshu-backup mend hub-1 ../x'; try "yanshu-backup mend hub-1 $G /etc/passwd"; try 'yanshu-backup begin hub-1 last=x'; try 'yanshu-backup begin hub-1 last=-1'; try "yanshu-backup commit hub-1 $G2"; try "yanshu-backup commit hub-1 $G2 x y"; try 'yanshu-backup prune hub-1 1 3 last=1'; try 'yanshu-backup prune hub-1 last=1 5'
$S -o ExitOnForwardFailure=yes -N -L 9999:127.0.0.1:22 2>/dev/null & sleep 1; (exec 3<>/dev/tcp/127.0.0.1/9999 && head -c 4 <&3) >/tmp/f 2>/dev/null; kill %1 2>/dev/null
[ -s /tmp/f ] && { echo "GOT THROUGH port forwarding"; bad=$((bad+1)); } || echo "refused  port forwarding"
echo "$bad got through on $1"
