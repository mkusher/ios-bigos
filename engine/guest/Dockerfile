# Minimal x86_64 Linux guest: kernel.img + rootfs.bin (ext2, busybox).
FROM ubuntu:22.04 AS base
RUN apt-get update && apt-get install -y --no-install-recommends \
    bc bison bzip2 ca-certificates curl e2fsprogs flex gcc gcc-x86-64-linux-gnu \
    git libc6-dev libc6-dev-amd64-cross libelf-dev libssl-dev make perl xz-utils
WORKDIR /work

FROM base AS kernel
ARG LINUX_TAG SAMPLE_COMMIT
RUN git clone -q -b "$LINUX_TAG" --depth 1 https://github.com/torvalds/linux
WORKDIR /work/linux
RUN curl -sSfL "https://raw.githubusercontent.com/ktock/qemu-wasm-sample/$SAMPLE_COMMIT/src/linux_x86_64_config" -o .config
RUN make ARCH=x86 CROSS_COMPILE=x86_64-linux-gnu- olddefconfig \
 && make ARCH=x86 CROSS_COMPILE=x86_64-linux-gnu- -j"$(nproc)" bzImage

FROM base AS rootfs
ARG BUSYBOX_VERSION
RUN curl -sSfL "https://busybox.net/downloads/busybox-$BUSYBOX_VERSION.tar.bz2" | tar xj --strip-components=1
# Ubuntu's cross libm.a is a linker script with native x86 paths; provide them.
RUN mkdir -p /usr/lib/x86_64-linux-gnu \
 && ln -s /usr/x86_64-linux-gnu/lib/libm-*.a /usr/x86_64-linux-gnu/lib/libmvec.a /usr/lib/x86_64-linux-gnu/
RUN make defconfig \
 && sed -i -e 's/.*CONFIG_STATIC is not set/CONFIG_STATIC=y/' -e 's/^CONFIG_TC=y/# CONFIG_TC is not set/' .config \
 && make CROSS_COMPILE=x86_64-linux-gnu- -j"$(nproc)" \
 && make CROSS_COMPILE=x86_64-linux-gnu- CONFIG_PREFIX=/rootfs install
RUN mkdir -p /rootfs/proc /rootfs/sys /rootfs/tmp /rootfs/dev /rootfs/root
COPY etc /rootfs/etc
COPY bin /rootfs/usr/local/bin
RUN mkdir -p /rootfs/usr/share/udhcpc && mv /rootfs/etc/udhcpc/default.script /rootfs/usr/share/udhcpc/ && rmdir /rootfs/etc/udhcpc
RUN chmod 755 /rootfs/etc/init.d/rcS /rootfs/usr/share/udhcpc/default.script /rootfs/usr/local/bin/*
RUN mke2fs -q -t ext2 -d /rootfs /rootfs.bin 8M

# Notices from the files that were compiled, as recorded by the kernel's and BusyBox's build system.
FROM kernel AS kernel-notices
COPY notices.pl /
RUN find . -name '.*.cmd' -exec cat {} + | tr -s ' \t\\' '\n' | sort -u | perl /notices.pl . > /NOTICES.txt

FROM rootfs AS busybox-notices
COPY notices.pl /
RUN find . -name '.*.cmd' -exec cat {} + | tr -s ' \t\\' '\n' | sort -u | perl /notices.pl . > /NOTICES.txt

# License texts, including the C and GCC libraries linked statically into BusyBox.
FROM base AS licenses
COPY --from=kernel-notices /work/linux/COPYING /NOTICES.txt /licenses/linux/
COPY --from=kernel-notices /work/linux/LICENSES /licenses/linux/LICENSES/
COPY --from=busybox-notices /work/LICENSE /NOTICES.txt /licenses/busybox/
RUN mkdir -p /licenses/glibc /licenses/gcc \
 && cp -L /usr/share/doc/libc6-dev-amd64-cross/copyright /usr/share/common-licenses/LGPL-2.1 /licenses/glibc/ \
 && cp -L /usr/share/doc/libgcc-11-dev-amd64-cross/copyright /usr/share/common-licenses/GPL-3 /licenses/gcc/

FROM scratch
COPY --from=licenses /licenses /licenses
COPY --from=kernel /work/linux/arch/x86/boot/bzImage /kernel.img
COPY --from=rootfs /rootfs.bin /rootfs.bin
