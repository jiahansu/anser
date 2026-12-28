# Runs in the db container: cuts the dump in the folder $ARGV[0] (pg_dump -Fd -Z none) into pieces in $ARGV[1].
# Standard input: the key, then the names of the pieces the host has already, a line each; those are not written again, or
# with a third argument into the folder "old" beside the rest (for the trial restore of a backup that is encrypted later).
# A piece ends after a row whose bytes say so (from 256 KB, at 8 MB at the latest): a row that is added, changed or
# gone moves no other end. Its name follows from what is in it, so an unchanged piece has the same name every night.
# Leaves: <name>.gz, LIST ("<file of the dump> <piece>" in order, "rows <file> <number>", last "end <number of lines>")
# and SUMS (sha256sum's form). A file has its name only after it was read back from the disk, opened, and gave its own
# name again: a run that is cut off leaves *.part and nothing that looks whole.
use strict; use warnings; use Digest::SHA qw(hmac_sha256_hex sha256_hex); use Compress::Zlib;
my ($from, $to, $old) = @ARGV; my ($key, %have); { my @in = split /\n/, do { local $/; <STDIN> } // ''; $key = shift @in; @have{@in} = () }
die "no key\n" unless length($key // '') >= 32;
my ($file, $piece, $list, $sums, $lines) = ('', '', '', '', 0);
sub name { substr(hmac_sha256_hex($_[0], $key), 0, 40) }
sub put { # name, bytes, what has to hold for the bytes that are on the disk
  my ($name, $bytes, $good) = @_; my $part = "$to/$name.part";
  open(my $out, '>:raw', $part) or die "$part: $!\n"; print {$out} $bytes or die "$part: $!\n"; close($out) or die "$part: $!\n";
  open(my $in, '<:raw', $part) or die "$part: $!\n"; my $back = do { local $/; <$in> } // ''; close $in;
  $good->($back) or die "$name: what was written is not what was read back\n";
  rename($part, "$to/$name") or die "$name: $!\n"; $sums .= sha256_hex($back) . "  $name\n" unless $name =~ m{^old/};
}
sub line { $list .= "@_\n"; $lines++ }
sub cut {
  my $name = name($piece);
  if (!exists $have{$name} or $old and !$have{$name}) {
    put((exists $have{$name} ? 'old/' : '') . "$name.gz", Compress::Zlib::memGzip($piece) // die("gzip\n"), sub { my $plain = Compress::Zlib::memGunzip(my $copy = $_[0]); defined $plain and name($plain) eq $name });
    $have{$name} = 1;
  }
  line($file, $name); $piece = '';
}
mkdir "$to/old" if $old;
opendir(my $all, $from) or die "$from: $!\n";
for (sort grep { !/^\./ } readdir $all) {
  $file = $_; my ($rows, $over) = (0, 0);
  open(my $in, '<:raw', "$from/$file") or die "$from/$file: $!\n";
  if ($file eq 'toc.dat') { local $/; $piece = <$in>; cut() }
  else {
    while (my $row = <$in>) {
      $piece .= $row; $over ||= $row eq "\\.\n"; $rows++ unless $over;
      cut() if length $piece >= 8 << 20 or length $piece >= 256 << 10 and unpack('%32C*', $row) % 1024 == 7;
    }
    cut() if length $piece;
    line('rows', $file, $rows);
  }
  die "$from/$file: $!\n" if $in->error; close $in;
}
$list .= "end $lines\n";
put('LIST', $list, sub { $_[0] eq $list }); my $what = $sums; put('SUMS', $what, sub { $_[0] eq $what });
