#!/usr/bin/perl
# Collects copyright and license comments from source files, so builds can carry them.
#   list-of-paths | notices.pl ROOT > NOTICES.txt
# Reads paths relative to the current directory. Ignores files that do not exist or lie outside ROOT.
use strict;
use warnings;
use Cwd 'realpath';
use Encode;

my $root = realpath(shift) // die "no such root\n";
my (%seen, %files);
while (my $path = <STDIN>) {
    chomp $path;
    next unless length $path && -f $path;
    my $real = realpath($path);
    next unless index($real, "$root/") == 0 && !$seen{$real}++;
    open my $in, '<:raw', $real or die "$real: $!\n";
    my $raw = do { local $/; <$in> } // '';
    my $text = eval { decode('UTF-8', $raw, Encode::FB_CROAK | Encode::LEAVE_SRC) } // decode('latin1', $raw);
    $text =~ s/\r//g;

    my $comment = qr{/\*.*?\*/|(?:^[ \t]*//[^\n]*(?:\n|\z))+}ms;
    # Assembly files may also use '#', which must not be confused with preprocessor lines.
    $comment = qr{$comment|(?:^\#(?:[ \t]+(?!include|define|undef|if|el|endif|error|pragma)[^\n]*)?(?:\n|\z))+}ms
        if $real =~ /\.[sS]$/;
    my @found;
    while ($text =~ /($comment)/g) {
        my $c = $1;
        next unless $c =~ /copyright|\(c\)\s*\d{4}|SPDX-License|permission is hereby|redistribution and use|licen[sc]ed under|general public licen[sc]e|public domain/i;
        $c =~ s{^\s*/\*+}{};
        $c =~ s{\*+/\s*$}{};
        $c =~ s{^[ \t]*(?://+|\*+(?!/)|\#+)?[ \t]?}{}mg;
        $c =~ s/[ \t]+$//mg;
        $c =~ s/^\n+|\s+$//g;
        push @found, $c if length $c;
    }
    push @{ $files{ join "\n\n", @found } }, substr($real, length($root) + 1) if @found;
}
die "no notices found under $root\n" unless %files;

binmode STDOUT, ':encoding(UTF-8)';
print "Copyright and license notices, copied from the source files used in this build.\n";
for my $notice (sort { $files{$a}[0] cmp $files{$b}[0] } map { @{ $files{$_} } = sort @{ $files{$_} }; $_ } keys %files) {
    print "\n", '=' x 78, "\n", join("\n", @{ $files{$notice} }), "\n", '-' x 78, "\n$notice\n";
}
