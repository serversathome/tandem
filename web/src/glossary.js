// Plain-language explanations for the words a newcomer is most likely to trip
// over. One place, so a term is explained the same way wherever it appears.
//
// Each entry: the labels it answers to (exactly as they appear on screen,
// compared without case), a title, and one or two short sentences.
// Better wording is very welcome: edit this file and nothing else.

const G = [
  // ----- storage -----
  [['Pool', 'Pools & disks', 'Storage pool'], 'Pool', 'A group of disks that work together as one big space. A pool can usually lose a disk without losing data, depending on how it was built.'],
  [['Dataset', 'Datasets & snapshots'], 'Dataset', 'A folder with superpowers. Each dataset can have its own snapshots, space limit, compression and permissions, which a plain folder cannot.'],
  [['Snapshot', 'Snapshots'], 'Snapshot', 'A frozen picture of a dataset or machine at one moment. It takes almost no space at first, and you can go back to it or pull single files out of it later.'],
  [['Snapshot schedules'], 'Snapshot schedule', 'Takes snapshots automatically, for example every night, and throws away old ones after the time you choose.'],
  [['Kept for', 'Keeps'], 'Retention', 'How long old copies are kept before they are deleted automatically to free space.'],
  [['Scheduled error checks (scrubs)', 'Scrub'], 'Scrub', 'TrueNAS reads every block in the pool and compares it with its checksum, repairing silent damage from a good copy. Normal to run every week or two.'],
  [['Replication'], 'Replication', 'Copies snapshots of a dataset to another pool or another TrueNAS, so a second copy exists if the first is lost.'],
  [['Cloud sync'], 'Cloud sync', 'Copies a folder to or from a cloud provider such as Google Drive or Backblaze. This is usually your off-site copy.'],
  [['Compression'], 'Compression', 'Data is squeezed as it is written and unpacked as it is read. It saves space, costs almost no speed, and is safe to leave on.'],
  [['Duplicate removal'], 'Deduplication', 'Stores identical blocks only once. It needs a lot of memory and is rarely worth switching on at home.'],
  [['Space limit'], 'Quota', 'The most space this dataset may use. Without a limit it can grow until the pool is full.'],
  [['Encrypted'], 'Encryption', 'The data on disk is scrambled and needs a key to read. Keep the key safe: without it the data is gone for good.'],
  [['Upper/lower case'], 'Case sensitivity', 'Whether "Photo.jpg" and "photo.jpg" count as the same file. Windows shares expect them to be the same.'],
  [['Space it holds'], 'Space held by a snapshot', 'Space that would be freed if this snapshot were deleted. It grows as the live data changes away from the snapshot.'],
  [['Health'], 'Disk health', 'A verdict from the report every drive keeps about itself (SMART): bad sectors, errors and self-test results. "Watch" means not failing, but worth checking your backups.'],
  [['Last self-test', 'Self-test history'], 'Self-test', 'A check the drive runs on itself. A short test takes about two minutes; a long test reads the whole surface and can take many hours.'],
  [['Serial', 'Serial number'], 'Serial number', 'Printed on the drive label. It is the reliable way to find the right physical disk, because names like sda can change after a restart.'],
  [['Drive’s own score'], 'Normalized value', 'The drive rates each attribute itself, usually from 100 or 200 downward. At or below the limit means the maker considers that attribute failed.'],
  // ----- sharing -----
  [['Windows and Mac shares (SMB)'], 'SMB share', 'The usual way to reach a folder from Windows, macOS and phones. It appears as a network drive.'],
  [['Linux shares (NFS)'], 'NFS share', 'The usual way for Linux machines and hypervisors to mount a folder. Access is granted by network address, not by password.'],
  [['Allowed'], 'Who may connect', 'The networks or addresses allowed to use this share. Empty means any computer that can reach the server.'],
  [['Permissions', 'May', 'Who'], 'Permissions', 'Who may read, change or open what. Simple Unix permissions give one owner, one group and everyone else; an access list (ACL) can name many users and groups.'],
  [['Access'], 'Share access', 'Whether people connecting through this share may change files or only read them.'],
  // ----- protection, tasks, services -----
  [['Data protection'], 'Data protection', 'Everything that keeps a second copy of your data: snapshots, replication, cloud sync and error checks.'],
  [['Checks whether one is due'], 'When TrueNAS considers a scrub', 'The day and time TrueNAS asks itself "is this pool due for a scrub?". Nothing happens at that moment unless the last scrub is old enough (see the next column).'],
  [['Runs at most every'], 'Minimum gap between scrubs', 'A scrub only starts if at least this many days have passed since the last one finished. With a weekly check and 35 days here, the pool is scrubbed about once every five weeks.'],
  [['Scheduled tasks'], 'Scheduled task', 'A command or job that TrueNAS runs by itself at set times (a cron job).'],
  [['Services', 'Service'], 'Service', 'A background program of the server, such as file sharing, the web interface or remote login. A service that is off does nothing and listens on no port.'],
  [['Starts with TrueNAS', 'Start with TrueNAS'], 'Start automatically', 'Whether this starts by itself whenever TrueNAS boots.'],
  [['Update profile'], 'Update profile', 'How early you get new TrueNAS versions. General is the tested, steady choice; Early Adopter gets releases sooner, with more risk.'],
  [['Alerts'], 'Alerts', 'Things TrueNAS wants you to know about, from routine notices to real problems. Dismissing one only hides it.'],
  // ----- apps -----
  [['Apps'], 'Apps', 'Software running on TrueNAS in containers. Tandem shows both kinds together: apps from the TrueNAS catalog, and any other Docker containers and compose stacks.'],
  [['Catalog apps', 'App'], 'Catalog app', 'An app installed from the TrueNAS app catalog. TrueNAS manages its settings and updates.'],
  [['Compose file'], 'Compose file', 'A text file describing one or more Docker containers that belong together (a stack): their images, ports, folders and settings.'],
  [['Image'], 'Image', 'The packaged software a container runs. Updating an app means pulling a newer image and recreating the container from it.'],
  [['Inside the container'], 'Mount', 'A folder on the server made visible inside the container at this path. Data written there survives when the container is replaced.'],
  [['Restarts by Docker', 'When it stops'], 'Restart policy', 'What Docker does when the container stops: leave it, or start it again by itself.'],
  // ----- network -----
  [['Gateway'], 'Gateway', 'The address of your router: where traffic goes when it is headed outside your own network.'],
  [['Name lookup (DNS)'], 'DNS', 'The servers that turn names like example.com into addresses. If these are wrong, updates and apps fail even though the network is up.'],
  [['MTU'], 'MTU', 'The largest packet the network card sends. 1500 is standard; change it only if your whole network is set up for larger frames.'],
  [['Hardware address'], 'MAC address', 'The fixed identifier of a network card. Routers use it to always hand out the same address to a device.'],
  [['IPv4 address', 'Addresses'], 'IP address', 'The number other devices use to reach this one on your network, for example 192.168.1.20.'],
  [['Gets its address'], 'DHCP or static', 'Automatic (DHCP) means your router picks the address and it may change. Fixed (static) means it always stays the same, which servers usually want.'],
  [['Extra routes'], 'Static route', 'A rule saying "to reach that network, go through this address". Only needed in unusual setups.'],
  [['Firewall'], 'Firewall', 'Whether Proxmox filters traffic to this network card using its firewall rules.'],
  [['Connected to'], 'Bridge', 'A virtual network switch on the host. Machines connected to the same bridge are on the same network as the host\'s physical port.'],
  // ----- proxmox -----
  [['Virtual machines & containers'], 'VMs and containers', 'A virtual machine is a whole pretend computer with its own operating system. A container (LXC) shares the host\'s Linux kernel, so it is lighter and starts faster but can only run Linux.'],
  [['Unprivileged container'], 'Unprivileged container', 'The container\'s administrator is an ordinary user on the host, so a break-out does much less harm. Leave this on unless something truly needs otherwise.'],
  [['QEMU guest agent'], 'Guest agent', 'A small helper installed inside a virtual machine. It lets Proxmox shut it down cleanly, see its addresses and take consistent backups.'],
  [['Start at boot', 'Starts with the host'], 'Start at boot', 'Whether this machine starts by itself when the server it runs on boots.'],
  [['Start and shutdown order'], 'Start and shutdown order', 'Which machines start first when the host boots, and shut down last. Useful when one machine needs another to be up before it.'],
  [['Boot order'], 'Boot order', 'Which disk, CD or network card this machine tries to start from first.'],
  [['Processor type'], 'Processor type', 'Which processor the machine believes it has. "host" is fastest; a generic type lets the machine move between different hosts.'],
  [['Machine type'], 'Machine type', 'The virtual motherboard. q35 is the modern choice; i440fx is older and the most compatible.'],
  [['Disk controller'], 'Disk controller', 'How virtual disks are attached. VirtIO SCSI is fastest; Windows needs its drivers loaded during install.'],
  [['Firmware'], 'Firmware (BIOS or UEFI)', 'How the machine starts up. UEFI is what modern systems and Windows 11 expect; SeaBIOS is the older style.'],
  [['Protection'], 'Protection', 'A safety catch. A protected machine or backup cannot be deleted until protection is switched off.'],
  [['Features'], 'Container features', 'Extra abilities for a container, such as nesting (needed to run Docker inside it).'],
  [['Console mode'], 'Console mode', 'What you see when you open the container\'s console: a login prompt (tty), a direct shell, or the raw console.'],
  [['Tags'], 'Tags', 'Labels you choose, for grouping and finding machines. They change nothing about how a machine runs.'],
  [['Backups', 'Recent backup runs'], 'Backup', 'A complete copy of a machine stored somewhere else, so it can be restored even if the machine or its disk is lost. A snapshot alone is not a backup.'],
  [['Holds'], 'What a storage holds', 'The kinds of things this storage is allowed to keep: machine disks, backups, installer images, templates.'],
  [['Proxmox storage', 'Stored on', 'Storage'], 'Storage', 'A place Proxmox can keep things: machine disks, backups, installer images and templates. Each storage allows only some of those.'],
  [['Waiting time (pressure)'], 'Pressure', 'How much of the time programs had to wait for processor, memory or disk. Near zero is healthy; sustained high numbers mean the host is overloaded.'],
  [['Load'], 'Load', 'Roughly how many programs want the processor at once. Up to the number of threads is fine; well above it means things are queueing.'],
  [['How they depend on each other', 'If TrueNAS goes down', 'Machines with disks here'], 'Dependencies', 'Proxmox machines whose disks live on a TrueNAS share stop working while TrueNAS is down or restarting. Plan restarts with that in mind.'],
  [['Error-correcting memory'], 'ECC memory', 'Memory that detects and fixes its own bit errors. Good for a storage server, not required.'],
  [['Kernel'], 'Kernel', 'The core of the operating system. A newly installed kernel only takes effect after a restart.'],
  // ----- Proxmox Backup Server -----
  [['Backup server', 'Backup servers'], 'Proxmox Backup Server', 'A separate program that stores the backups Proxmox makes. It keeps only one copy of identical data, checks that backups still read back, and removes old ones on a schedule.'],
  [['Jobs', 'Housekeeping'], 'Housekeeping jobs', 'The chores a backup server does by itself: removing old backups (prune), freeing their space (clean-up) and checking that the kept ones still read back (verification).'],
  [['pbs-activity'], 'Activity', 'Every task the backup server ran: backups arriving, restores, verification, pruning and clean-up. Choose a line to read exactly what it did.'],
  [['Datastore', 'pbs-datastore'], 'Datastore', 'The folder on the backup server where backups are kept. One backup server can have several, for example on different disks.'],
  [['Backups kept'], 'Backups kept', 'How many backups are stored right now, and of how many different machines. Each machine usually has several, one per day or week.'],
  [['Checked and readable', 'pbs-checked'], 'Verification', 'The backup server has read this backup back from disk and every piece was intact. Until a backup has been checked, nobody knows whether it can really be restored.'],
  [['Saved by storing identical data once'], 'Deduplication', 'Backups of the same machine are mostly identical from one day to the next. The backup server stores each identical piece only once, so ten backups take far less than ten times the space.'],
  [['Expected to be full'], 'Expected to be full', 'A guess from how fast the datastore has been growing lately. It moves when your backups or the pruning change.'],
  [['Waiting for the next clean-up'], 'Waiting for clean-up', 'Space held by backups that were already removed. It is only given back when the clean-up (garbage collection) job runs.'],
  [['pbs-job'], 'Job', 'What the job does. Prune removes old backups, clean-up frees their space, verification checks the ones that are kept.'],
  [['pbs-when'], 'When', 'How often the job runs by itself, on the backup server\'s own clock.'],
  [['pbs-last'], 'Last run', 'How the most recent run ended. "Cut short" means something stopped it before it finished, such as a restart; it will try again at its next time, or you can run it now.'],
  [['pbs-next'], 'Next run', 'When the job will next start by itself, shown in your own time zone.'],
  [['pbs-machine'], 'Machine', 'The virtual machine or container these backups belong to, by the name it had when it was last backed up.'],
  [['pbs-count'], 'Backups', 'How many backups of this machine are kept right now. Pruning decides how many that is.'],
  [['Newest', 'Newest size'], 'Newest backup', 'When the most recent backup of this machine arrived and how big the machine was. If this is older than your backup schedule, backups have stopped arriving.'],
  [['pbs-protected'], 'Protected', 'A protected backup is never removed by pruning, however old it gets. Use it for a backup you want to keep, for example from before a big change.'],
  [['pbs-taken'], 'Taken', 'When this backup was made. It holds the machine exactly as it was at that moment.'],
  [['pbs-size'], 'Size', 'How big the machine\'s data was in this backup. Because identical data is stored once, it takes much less than this on the backup server.'],
  [['pbs-what'], 'What', 'The kind of task, and what it worked on: a datastore, or one machine\'s backups.'],
  [['Started by'], 'Started by', 'Who asked for the task. A name with an exclamation mark is an API token: Proxmox sending a backup, or Tandem starting a job. root@pam with no token is the backup server\'s own schedule.'],
  [['pbs-task-when'], 'When', 'When the task started, in your own time zone.'],
  [['Took'], 'Took', 'How long the task ran from start to finish.'],
  [['pbs-result'], 'Result', 'How the task ended. Choose the line to read its log, which says exactly what went wrong when it did.'],
];

const INDEX = new Map();
G.forEach(([labels, title, text]) => labels.forEach((l) => INDEX.set(l.toLowerCase(), { title, text })));

// The explanation for a label as shown on screen, or null if there is none.
export function explain(label) {
  if (typeof label !== 'string') return null;
  return INDEX.get(label.trim().toLowerCase()) || null;
}
