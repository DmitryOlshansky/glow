# Glow
## A computer that stays connected, no matter where you go

*The Glow Manifesto — 18 December 2026*

### 1. The idea

Glow began with a simple observation in 2018: almost every device around us is already connected to a network, yet we continue to treat each device as a separate computer.

A television has a screen and a video decoder. So does a smartphone. A desktop, a phone and a smart speaker can all reproduce audio. Files reside on many different devices. A home server may have far more computing power than the phone in our pocket.

Why should the usefulness of a stereo system depend on whether it is plugged into a computer or connected to a phone over Bluetooth? Why should the location of a file determine which device can open it? Why should a computation stop at the edge of the device we happen to be holding?

If these resources are connected, reachable, compatible and authorized for use, the physical boundaries between their host machines should not define the boundaries of our computing environment.

Glow is an attempt to realize that idea.

### 2. One computer, many devices

Glow is a **networked meta-operating system** that brings trusted devices into a common resource environment.

The computer is not the laptop, the phone or the server. It is the collection of capabilities available to its user across the network.

Each device can contribute resources and consume resources provided by others. Computation can happen on a server, storage can reside on a NAS, graphical output can appear on a television, sound can play through a stereo attached to a phone, and user input can originate from a tablet.

An application should be able to select the resources it needs without treating these devices as fundamentally different categories of computer.

Physical attachment is a deployment detail. It is not necessarily an application boundary.

### 3. Resources are the common language

Traditional computing has accumulated separate protocols for file sharing, remote execution, remote desktops, media casting, peripheral forwarding and device control. Each solves a real problem, but each tends to define its own model of identity, discovery, communication and interaction.

Glow begins with a different question: **what resources does each participant provide?**

A resource exposes a typed interface with a well-defined behavioral contract. Applications discover, select, consume and provide these interfaces. A physical camera, a recording and a simulated camera can offer the same capture capability. A television and a phone can offer compatible video presentation capabilities. A software audio sink and a physical speaker can be used through a common interface.

Compatibility is determined by behavior, negotiated capabilities and permissions, not by operating system, location or implementation.

Glow's core is deliberately small:

- Resources provide addressable identity and capabilities.
- Firefly RPC expresses discrete operations.
- Typed streams express continuous data flows.

From these primitives, higher-level facilities emerge: files, logs, processes, screens, devices, services and distributed pipelines. They belong to a resource ecosystem, not an ever-growing collection of special-purpose kernel mechanisms.

### 4. Applications as consumers and providers

An application is not merely a program that runs on a machine. In Glow, it can be understood as a participant in a network of resources.

It consumes capabilities: storage, computation, input, graphical presentation, sound and the services it depends on.

Equally importantly, it provides capabilities: an interface for another application, a stream of data, an interactive screen, a persistent log, a transformation or an entirely new resource.

Where practical, these dependencies should be bound dynamically. A user should be able to select a suitable output device or input source for an application rather than be constrained by what happens to be attached to its execution host.

The origin of a capability should not matter when implementations meet the same contract. The ability to replace one provider with another should be a normal feature of the system, subject to the semantics and constraints of the resource.

Composition should be the default method of building new functionality.

### 5. The computing environment follows the user

Imagine starting an application at home and continuing to use it on a phone while riding a bus. The application's process can remain on the home server. Its data need not be copied to the phone. The interface can be presented wherever the user chooses.

Later, the same running application may appear on a television or laptop. A suitable audio sink, keyboard or camera can be selected independently of the application process.

The user's interaction moves; the computation does not necessarily need to.

Glow separates computation, storage, graphical presentation and physical I/O. It seeks continuity of application identity and state across devices instead of requiring a separate copy of the user's computing environment on each machine.

Continuous accessibility is an aim, not a promise that networks never fail. Unreachable resources, network partitions, device shutdowns and permission changes must be handled explicitly.

### 6. A meta-OS, not a replacement OS

Glow is meant to build on whatever operating systems, applications and device interfaces already exist.

Linux, Windows, mobile platforms and web browsers can participate through providers and adapters. A browser can be a substantial application runtime, a graphical compositor and, where permitted, a device provider. A legacy application may participate with little or no modification through suitable integration layers.

Existing drivers, filesystems, libraries and protocols embody decades of engineering. Glow need not discard that work. It should make their useful capabilities accessible through common resource contracts.

A device may eventually implement Firefly directly. An operating system might be designed around Glow from its first instruction, without legacy compatibility layers. Such an implementation could be simpler, more efficient or better suited to dedicated hardware.

But **a Glow-native operating system is a possibility and an optimization, not an inevitable future or a prerequisite for the project.**

Provider diversity is a strength. Requiring everyone to rewrite their software would defeat the purpose of interoperability.

### 7. Three perspectives on the same system

Glow can be understood as three things at once.

**A kind of VPN.** It establishes a trusted, addressable overlay spanning local networks and the Internet. It makes resources reachable across physical network boundaries, while accounting for authentication, routing and availability.

**A distributed application platform.** It gives applications a common way to discover capabilities, invoke operations, exchange typed data and compose services across heterogeneous runtimes.

**A computer made of network-connected components.** It allows computation, storage, presentation and physical interaction to form a logical computing environment independent of the boundaries of individual machines.

The three perspectives reinforce one another. Connectivity enables resources to communicate. Resource contracts enable applications to compose them. The composed environment becomes the computer the user experiences.

### 8. Architectural commitments

**Decentralization.** A resource's authoritative provider and owning node do not need a central application server to dictate its use. Discovery can be replicated, and data can flow directly between authorized endpoints where possible.

**Interoperability.** Interfaces and behavioral contracts matter more than implementation language, operating system or hardware architecture. Legacy and native implementations should be able to coexist.

**Interchangeability.** A capability can be fulfilled by a suitable physical, virtual, simulated or composite provider. Differences in latency, format, availability and semantics must not be hidden.

**User control.** The user should be able to determine which resources are made available, to whom, and which an application uses. Membership in a trusted network is not blanket permission to read files, open cameras, listen to microphones or run programs.

**Explicit boundaries.** The network is not a perfect hardware bus. Failure, timing, bandwidth, locality, consent and physical safety matter. A resource interface must express the constraints needed for correct use.

**Incremental progress.** Each working provider, application and standard interface should add value to the same ecosystem. The vision should not depend upon delivering a complete new operating system before anything becomes useful.

**A minimal foundation.** Glow's core handles the common infrastructure; application facilities are implemented as resources. New capabilities should be introduced through composable interfaces whenever possible, rather than privileged protocol additions.

### 9. From vision to architecture

The project translates these ideas into independently implementable pieces:

| Foundation | Role |
|---|---|
| Glow node and resource registry | Trusted connectivity, IPv6 resource addressing, discovery and lifecycle |
| Firefly | Typed resource operations and references |
| GPE-001 — Firefly Typed Streams | Continuous data transfer and distributed dataflow |
| GPE-002 — Distributed Screens | Application presentation independent of execution location |
| GPE-002.1 — DOM Screen Profile | Structured, locally rendered browser interfaces |
| GPE-003 — Distributed Devices | Common interfaces for heterogeneous physical and virtual capabilities |

Future work may standardize dynamic resource binding and personal workspaces. These are extensions of the same model, not requirements to replace existing platforms or expand the initial registry implementation.

The first useful step is modest: connect trusted nodes, establish resource identity and discovery, and reliably invoke a capability on another device. Every additional resource interface makes the environment more useful.

### 10. The ambition

A home full of connected devices should feel less like a collection of separate computers requiring separate applications and more like a coherent computing environment.

The same applies when the user leaves home. The personal computing environment should not be defined by the device in their hand or the network to which that device happens to be connected.

Glow's ambition is not to make all devices identical. It is to let their differences become useful, while giving applications a common language in which to use them.

The computer becomes the resources available to its user, rather than a particular box.

**Glow — a computer that stays connected, no matter where you go.**
