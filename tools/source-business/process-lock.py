import fcntl
import os
import stat
import sys

fd = os.open(sys.argv[1], os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
if not stat.S_ISREG(os.fstat(fd).st_mode):
    sys.exit(74)
try:
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError:
    sys.exit(73)
sys.stdout.write("locked\n")
sys.stdout.flush()
while sys.stdin.buffer.read(1):
    pass
os.close(fd)
